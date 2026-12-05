package com.maglev.engine.share

import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log

/**
 * The switch behind Settings › Browser › Open links from other apps.
 *
 * plugins/withShareIntents.js declares an `<activity-alias>` ([ALIAS]) that makes Maglev a browser in Android's eyes,
 * enabled in the manifest. Turning the switch off disables that alias with [PackageManager.setComponentEnabledSetting]
 * and `DONT_KILL_APP`; turning it on goes back to the manifest value. The alias has no launcher entry, so there is
 * nothing to flash and the change is made at once. Android keeps the state, so nothing here needs a lock.
 */
object OpenLinks {
    /** Fully qualified like the app icon aliases, so the PR and beta builds resolve the same class. */
    const val ALIAS = "com.maglev.OpenWebLink"

    private const val TAG = "MaglevOpenLinks"

    private fun component(context: Context) = ComponentName(context.packageName, ALIAS)

    /** Whether a raw PackageManager state means the alias answers links. DEFAULT is the manifest value, which is on. */
    fun isOnState(state: Int): Boolean =
        state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED || state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT

    /**
     * Switches the alias. Skips the call when the state already matches. Returns false when Android refused or the alias
     * is missing from this build; it never throws.
     */
    fun set(context: Context, on: Boolean): Boolean = try {
        val pm = context.packageManager
        val c = component(context)
        val state = pm.getComponentEnabledSetting(c)
        val want = if (on) PackageManager.COMPONENT_ENABLED_STATE_DEFAULT else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        if (state != want) pm.setComponentEnabledSetting(c, want, PackageManager.DONT_KILL_APP)
        true
    } catch (e: Throwable) {
        Log.w(TAG, "could not change the setting", e)
        false
    }

    /** Whether the alias is on, and whether Maglev holds the default browser role (false below Android 10). */
    fun state(context: Context): Map<String, Boolean> {
        val on = try {
            isOnState(context.packageManager.getComponentEnabledSetting(component(context)))
        } catch (e: Throwable) {
            false
        }
        val isDefault = try {
            Build.VERSION.SDK_INT >= 29 && context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_BROWSER) == true
        } catch (e: Throwable) {
            false
        }
        return mapOf("on" to on, "isDefault" to isDefault)
    }
}
