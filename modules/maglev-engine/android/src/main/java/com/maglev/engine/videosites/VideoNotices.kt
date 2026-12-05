package com.maglev.engine.videosites

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.maglev.engine.R
import com.maglev.engine.service.MaglevTorrentService
import com.maglev.engine.share.ShareHandoff
import org.json.JSONObject

/**
 * Notifications for video work that runs with no screen open: the playlist queue's progress and result, and (with the
 * Quick card) a background job that couldn't add its video. A failure is never silent: it posts here with the reason
 * and one action, and Transfers keeps a line for it until dismissed, so notifications being off still can't hide it.
 *
 * Progress goes on the quiet Transfers channel. An ending with something that went wrong goes on "Problems"; an ending
 * where every video was added goes on "Completed".
 */
object VideoNotices {
    const val CH_PROBLEMS = "maglev_problems"
    private const val CH_TRANSFERS = "transfers"
    private const val CH_COMPLETED = "completed"

    /** One notification per queue or job, so its progress, then its result, replace each other in place. */
    fun idFor(workId: String): Int = 8000 + (workId.hashCode() and 0x3FFF)

    /**
     * True when a job's failure would reach the user: Maglev's notifications are on (POST_NOTIFICATIONS granted on
     * Android 13 and later, and not turned off) and the Problems channel isn't blocked. A share with Download right away
     * on checks this first; without it, a failure after the bar would only be a line in Transfers, so the card opens.
     */
    fun canPost(c: Context): Boolean = try {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) {
            false
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            true
        } else {
            ensureChannel(c)
            val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            (nm.getNotificationChannel(CH_PROBLEMS)?.importance ?: NotificationManager.IMPORTANCE_NONE) != NotificationManager.IMPORTANCE_NONE
        }
    } catch (t: Throwable) {
        false
    }

    fun ensureChannel(c: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CH_PROBLEMS) != null) return
        nm.createNotificationChannel(
            NotificationChannel(CH_PROBLEMS, "Problems", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "A video Maglev couldn't add, and why"
            },
        )
        com.maglev.engine.service.Notifications.ensureChannels(c)
    }

    /** Opens [route] in the app through the one-shot store, like every other notification tap. */
    private fun open(c: Context, route: String, code: Int): PendingIntent = PendingIntent.getActivity(
        c, code, ShareHandoff.routeIntent(c, "maglev://$route"),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun stopQueue(c: Context, queueId: String): PendingIntent {
        val i = Intent(c, MaglevTorrentService::class.java)
            .setAction(MaglevTorrentService.ACTION_STOP_QUEUE)
            // The data makes each queue's Stop its own PendingIntent.
            .setData(Uri.parse("maglev-queue:$queueId"))
            .putExtra(MaglevTorrentService.EXTRA_QUEUE_ID, queueId)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(c, idFor(queueId), i, flags)
        } else {
            PendingIntent.getService(c, idFor(queueId), i, flags)
        }
    }

    fun queueRoute(queueId: String) = "choose-videos?queue=" + Uri.encode(queueId)

    /** "Adding 3 of 24…" with Stop adding, while the queue runs. */
    fun queueProgress(c: Context, queueId: String, at: Int, total: Int) {
        post(
            c, idFor(queueId),
            NotificationCompat.Builder(c, CH_TRANSFERS)
                .setSmallIcon(R.drawable.ic_tile_maglev)
                .setContentTitle(QueueText.progress(at, total))
                .setProgress(total, (at - 1).coerceAtLeast(0), false)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setContentIntent(open(c, queueRoute(queueId), idFor(queueId)))
                .addAction(0, "Stop adding", stopQueue(c, queueId))
                .build(),
        )
    }

    /** The queue's result: "Added 22 of 24. 2 couldn't be downloaded." with Show details. */
    fun queueEnded(c: Context, q: JSONObject) {
        val id = q.optString("id")
        val counts = QueueText.counts(q)
        // An Undo ends with the app's own notice; nothing is posted for it.
        if (q.optString("state") == "undone") return
        val problem = counts.added < counts.total
        post(
            c, idFor(id),
            NotificationCompat.Builder(c, if (problem) CH_PROBLEMS else CH_COMPLETED)
                .setSmallIcon(if (problem) android.R.drawable.stat_sys_warning else R.drawable.ic_tile_maglev)
                .setContentTitle(QueueText.result(q.optString("state"), counts, q.optBoolean("batch")))
                .setAutoCancel(true)
                .setCategory(if (problem) NotificationCompat.CATEGORY_ERROR else NotificationCompat.CATEGORY_STATUS)
                .setContentIntent(open(c, queueRoute(id), idFor(id)))
                .addAction(0, "Show details", open(c, queueRoute(id), idFor(id) + 1))
                .build(),
        )
    }

    /** A background job's Try again: the service puts the job back to read again. Not exported, so only Maglev sends it. */
    private fun retryJob(c: Context, jobId: String): PendingIntent {
        val i = Intent(c, MaglevTorrentService::class.java)
            .setAction(MaglevTorrentService.ACTION_RETRY_JOB)
            .setData(Uri.parse("maglev-job:$jobId"))
            .putExtra(MaglevTorrentService.EXTRA_JOB_ID, jobId)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(c, idFor(jobId) + 2, i, flags)
        } else {
            PendingIntent.getService(c, idFor(jobId) + 2, i, flags)
        }
    }

    /**
     * A background job that ended without adding its video: [title] and [body] are the error card's. Its one way out is
     * [actionLabel] opening [route], or Try again when [retry] is set. A tap on the notice opens Transfers, which keeps
     * the job's line until it's dismissed.
     */
    fun jobFailed(c: Context, jobId: String, title: String, body: String, actionLabel: String?, route: String?, retry: Boolean) {
        val b = NotificationCompat.Builder(c, CH_PROBLEMS)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_ERROR)
            .setContentIntent(open(c, "from/notification", idFor(jobId)))
        if (retry && actionLabel != null) b.addAction(0, actionLabel, retryJob(c, jobId))
        else if (actionLabel != null && route != null) b.addAction(0, actionLabel, open(c, route, idFor(jobId) + 1))
        post(c, idFor(jobId), b.build())
    }

    fun cancel(c: Context, workId: String) {
        try {
            NotificationManagerCompat.from(c).cancel(idFor(workId))
        } catch (_: Exception) {
        }
    }

    private fun post(c: Context, id: Int, n: android.app.Notification) {
        try {
            ensureChannel(c)
            val nm = NotificationManagerCompat.from(c)
            if (nm.areNotificationsEnabled()) nm.notify(id, n)
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS not granted: the Transfers line still shows it.
        }
    }
}

/** The queue's words, kept apart from Android so a JVM test can read them. */
object QueueText {
    data class Counts(val total: Int, val added: Int, val notAdded: Int)

    fun progress(at: Int, total: Int) = "Adding $at of $total…"

    fun counts(q: JSONObject): Counts {
        val arr = q.optJSONArray("entries") ?: return Counts(0, 0, 0)
        var added = 0
        for (i in 0 until arr.length()) {
            val r = arr.optJSONObject(i)?.optString("result")
            if (r == "added" || r == "duplicate") added++
        }
        return Counts(arr.length(), added, arr.length() - added)
    }

    /** "Already in Maglev" counts as added: the video is there. */
    fun result(state: String, n: Counts, batch: Boolean = false): String = when {
        state == "full" -> "Storage full. Added ${n.added} of ${n.total}."
        state == "stopped" -> "Stopped. Added ${n.added} of ${n.total}."
        batch -> if (n.notAdded == 0) {
            if (n.total == 1) "Added 1 link." else "Added all ${n.total} links."
        } else {
            val couldnt = if (n.notAdded == 1) "1 couldn't be added." else "${n.notAdded} couldn't be added."
            "Added ${n.added} of ${n.total}. $couldnt"
        }
        else -> if (n.notAdded == 0) {
            if (n.total == 1) "Added 1 video." else "Added all ${n.total} videos."
        } else {
            val couldnt = if (n.notAdded == 1) "1 couldn't be downloaded." else "${n.notAdded} couldn't be downloaded."
            "Added ${n.added} of ${n.total}. $couldnt"
        }
    }
}
