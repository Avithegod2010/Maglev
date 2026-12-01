package com.maglev.engine.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import com.maglev.engine.EngineHost

/**
 * Receives the PackageInstaller session status.
 * The PendingIntent that points here is FLAG_MUTABLE because the system adds EXTRA_STATUS to it (API 31+).
 */
class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent == null) return
        val app = context.applicationContext
        if (intent.action == ACTION_INSTALL) return startInstall(app, intent)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val now = UpdateStore.installing(app)
        // A status about another session than the install in flight is old news: the one `install` abandoned before it
        // opened this one answers ABORTED, and that must not clear this install's state or cancel it in the app.
        val about = sessionOf(intent)
        if (about >= 0 && about != (now?.sessionId ?: -1)) {
            UpdateAudit.record(app, "system", "installResult", "other", "ignored", "STALE_SESSION")
            return
        }
        if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) UpdateStore.clearSession(app)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // Kept so a check that sees this release pulled can abandon the waiting session.
                val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
                if (session >= 0 && now != null) UpdateStore.setSession(app, session, now.versionCode)
                val confirm = confirmIntent(intent) ?: return emit(app, sessionOf(intent), failure("INSTALL_FAILED", "Android didn't install the update."))
                if (AppUpdater.inForeground) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        app.startActivity(confirm)
                        emit(app, sessionOf(intent), mapOf("ok" to true, "status" to "needs_user"))
                    } catch (e: Exception) {
                        // The confirm screen waits in a notification instead; the app must still leave Installing.
                        UpdateNotices.showConfirm(app, AppUpdater.installingVersion(app), confirm)
                        emit(app, sessionOf(intent), mapOf("ok" to true, "status" to "needs_user"))
                    }
                } else {
                    UpdateNotices.showConfirm(app, AppUpdater.installingVersion(app), confirm)
                    emit(app, sessionOf(intent), mapOf("ok" to true, "status" to "needs_user"))
                }
            }
            // The system restarts Maglev's process as part of the install. MY_PACKAGE_REPLACED posts the notice.
            PackageInstaller.STATUS_SUCCESS -> emit(app, sessionOf(intent), mapOf("ok" to true, "status" to "installed"))
            // You cancelled: the file stays and the card offers Install again. Never remembered.
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                AppUpdater.clearInstalling(app)
                emit(app, sessionOf(intent), failure("INSTALL_CANCELLED", "The update wasn't installed."))
            }
            PackageInstaller.STATUS_FAILURE_STORAGE -> {
                AppUpdater.clearInstalling(app)
                emit(app, sessionOf(intent), failure("STORAGE_FULL", "There isn't enough space to install the update."))
            }
            // A scan or a policy said no, for now. The file stays; automatic installs stop after a few of these.
            PackageInstaller.STATUS_FAILURE_BLOCKED -> {
                AppUpdater.clearInstalling(app)
                if (now != null && now.mode == UpdatePicker.MODE_SIGNED) UpdateStore.addBlocked(app, now.versionCode)
                emit(app, sessionOf(intent), failure("INSTALL_BLOCKED", "Android blocked the update. Tap to try again."))
            }
            // Refused for good. The bytes were the signed release's (verify ran right before the commit), so this
            // phone remembers it and the next check picks something else. Unsigned finds are never remembered.
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, PackageInstaller.STATUS_FAILURE_INVALID -> {
                AppUpdater.clearInstalling(app)
                if (now != null && now.mode == UpdatePicker.MODE_SIGNED && now.versionCode > 0) {
                    UpdateStore.rememberCantInstall(app, now.versionCode, "android refused: $status")
                    AppUpdater.deleteRelease(app, now.sha256)
                    UpdateStore.setInstalling(app, null)
                    emit(app, sessionOf(intent), failure("CANT_INSTALL_HERE", "This update can't install on this phone."), recordCleared = true)
                } else {
                    emit(app, sessionOf(intent), failure("INSTALL_FAILED", "Android didn't install the update."))
                }
            }
            // FAILURE_CONFLICT, FAILURE_TIMEOUT, FAILURE: keep the file and try again later.
            else -> {
                AppUpdater.clearInstalling(app)
                emit(app, sessionOf(intent), failure("INSTALL_FAILED", "Android didn't install the update."))
            }
        }
    }

    /** The PackageInstaller session a status broadcast is about, or -1. */
    private fun sessionOf(intent: Intent): Int = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)

    /** The notification's Install action. Falls back to the plain "ready" notice, which opens About. */
    private fun startInstall(app: Context, intent: Intent) {
        val path = intent.getStringExtra(EXTRA_PATH)
        val sha = intent.getStringExtra(EXTRA_SHA)
        val version = intent.getStringExtra(EXTRA_VERSION) ?: ""
        if (path == null || sha == null) {
            UpdateNotices.show(app, "ready", version)
            return
        }
        val pending = goAsync()
        Thread {
            try {
                val res = AppUpdater.install(app, path, false, sha)
                UpdateAudit.record(app, "notification", "install", "readyAsk", (res["status"] as? String) ?: "failed", res["code"] as? String)
                if (res["ok"] != true) {
                    emit(app, (res["sessionId"] as? Number)?.toInt() ?: -1, res)
                    // After these the file is gone and the release is no longer offered: no notice to tap again.
                    if (res["code"] in DROPS_FILE) UpdateNotices.clear(app, "ready") else UpdateNotices.show(app, "ready", version)
                } else if (res["status"] == "needs_permission") {
                    UpdateNotices.show(app, "ready", version)
                }
            } finally {
                pending.finish()
            }
        }.start()
    }

    private fun confirmIntent(intent: Intent): Intent? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }

    private fun failure(code: String, message: String): Map<String, Any?> =
        linkedMapOf("ok" to false, "code" to code, "message" to message)

    /**
     * Tells the app. With no JS listening (the emitter is null) the result is kept for the next resume instead of dropped,
     * and either way it goes in the audit trail.
     */
    private fun emit(app: Context, session: Int, body: Map<String, Any?>, recordCleared: Boolean = false) {
        UpdateAudit.record(app, "system", "installResult", "installing", (body["status"] as? String) ?: "failed", body["code"] as? String)
        val emitter = EngineHost.emitter
        // The app drops an event for a session other than the one it started, so every event names its session.
        if (emitter == null) UpdateStore.putResult(app, body, session, recordCleared) else emitter.invoke("onUpdateResult", body + ("sessionId" to session.toDouble()))
    }

    companion object {
        const val ACTION_STATUS = "com.maglev.engine.update.INSTALL_STATUS"
        const val ACTION_INSTALL = "com.maglev.engine.update.INSTALL_NOW"
        const val EXTRA_PATH = "path"
        const val EXTRA_SHA = "sha256"
        const val EXTRA_VERSION = "version"
        /** Install refusals after which the file is deleted: the same list as DROPS_FIND in utils/update/index.ts. */
        private val DROPS_FILE = setOf("UPDATE_INVALID", "CANT_INSTALL_HERE", "UPDATE_PULLED", "UPDATE_SUPERSEDED")
    }
}
