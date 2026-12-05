package com.maglev.engine.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.maglev.engine.R
import com.maglev.engine.share.ShareHandoff

/** Aggregate view of the torrent list used for the ongoing notification and service decisions. */
data class TransferSummary(
    val downloading: Int = 0,
    val seeding: Int = 0,
    val queued: Int = 0,
    val pausedByUser: Int = 0,
    /** Aggregate progress of unfinished transfers, 0..100, or -1 when nothing is downloading. */
    val progressPct: Int = -1,
    val downBps: Long = 0,
    val upBps: Long = 0,
    /** Torrents waiting on Wi-Fi, battery or charging rules. */
    val pausedByRules: Int = 0,
    val checking: Int = 0,
    /** Torrents still fetching metadata. Dropped to 0 after 10 minutes with nothing else going on. */
    val initializing: Int = 0,
    /** Name of the primary torrent: highest down_bps while downloading, else the most recently added. */
    val primaryName: String? = null,
    /** ETA of the primary downloading torrent in seconds, -1 when unknown. */
    val primaryEtaSecs: Long = -1,
    /** Aggregate progress of DOWNLOADING torrents only, 0..100, or -1. */
    val downloadingPct: Int = -1,
    /** Id when exactly one torrent is downloading (or, with nothing downloading, exactly one is seeding). */
    val singleTorrentId: String? = null,
    /** Governance reason of rule-paused torrents: "wifi_only", "battery", "charging_only", "network_unvalidated", "vpn_required", "seed_metered", or null. */
    val ruleReason: String? = null,
    /** Torrents paused by the schedule (not counted in [pausedByRules], so they never keep the service alive). */
    val pausedBySchedule: Int = 0,
    /** "HH:MM" when the schedule next changes, for the scheduled-pause notification. */
    val scheduleResumeAt: String? = null,
    /** A player was fed stream bytes in the last 60 s. Counts as real work. */
    val streaming: Boolean = false,
    /** Boost's line for the notification's header, or null. */
    val boostText: String? = null,
    /** Boost is running or waiting for mobile data, so Stop boost is offered. */
    val boostStoppable: Boolean = false,
    /**
     * Of [pausedByUser], the ones Pause all stopped. Resume all starts these and nothing else: a download you paused
     * by hand stays paused.
     */
    val pausedByAll: Int = 0,
) {
    val active: Int get() = downloading + seeding

    /** Active plus torrents that are queued, initializing or checking, plus a live stream. Counts as real work. */
    val busy: Int get() = active + queued + checking + initializing + (if (streaming) 1 else 0)

    val lookingForInfo: Boolean get() = active + queued + checking == 0 && initializing > 0 && !streaming
}

object Notifications {
    const val CH_TRANSFERS = "transfers"
    const val CH_COMPLETED = "completed"
    const val ID_ONGOING = 4101
    const val ID_TIMEOUT = 4102
    const val CH_REMINDERS = "maglev_reminders"
    const val ID_SCHEDULE_READY = 4103
    const val GROUP_COMPLETED = "maglev_completed"
    /** One per download: the summary and a notification for each download, shown as one group. */
    const val GROUP_DOWNLOADS = "maglev_downloads"
    const val ID_COMPLETED_SUMMARY = 4999
    /** The one notification, with the one sound, when a batch of downloads is over. */
    const val ID_BATCH_DONE = 4109

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val transfers = NotificationChannel(CH_TRANSFERS, "Transfers", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Ongoing downloads and seeding"
            setShowBadge(false)
        }
        val completed = NotificationChannel(CH_COMPLETED, "Completed", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Finished downloads and alerts"
        }
        val reminders = NotificationChannel(CH_REMINDERS, "Reminders", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Scheduled downloads and new feed matches that need a tap to start"
        }
        nm.createNotificationChannel(transfers)
        nm.createNotificationChannel(completed)
        nm.createNotificationChannel(reminders)
    }

    /**
     * Opens the app on a route (maglev://torrent/<id>, free-space, or from/notification for a tap with no page of its own).
     * The route goes through the one-shot store, so a later start from the icon never replays it.
     */
    private fun contentIntent(context: Context, torrentId: String? = null, route: String? = null): PendingIntent? {
        val link = when {
            route != null -> "maglev://$route"
            torrentId != null -> "maglev://torrent/" + Uri.encode(torrentId)
            // A plain tap is not a plain launch: maglev://from/notification keeps the new-feature dialog waiting.
            else -> "maglev://from/notification"
        }
        // Different data makes a distinct PendingIntent, so one request code is enough.
        return PendingIntent.getActivity(
            context, 0, ShareHandoff.routeIntent(context, link), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun serviceAction(context: Context, action: String, code: Int): PendingIntent {
        val i = Intent(context, MaglevTorrentService::class.java).setAction(action)
        return PendingIntent.getService(context, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /**
     * Tapping a notification is an exempt user action, so this may start the foreground service
     * (https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start).
     */
    private fun serviceStart(context: Context, action: String, code: Int): PendingIntent {
        val i = Intent(context, MaglevTorrentService::class.java).setAction(action)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(context, code, i, flags)
        } else {
            PendingIntent.getService(context, code, i, flags)
        }
    }

    /** "12 min" style, without the word "left". Null when unknown. */
    fun eta(secs: Long): String? = DownloadNoticeText.eta(secs)

    /** The same text the app shows (`SpeedText`, twin of `formatSpeed`). */
    fun speed(bps: Long): String = SpeedText.format(bps)

    /**
     * Android 16 only: whether the expanded rows go in the content text under the segmented bar. A notification has one
     * style and `ProgressStyle` has no rows or expand chevron: Android 16 shows the title, about two lines of text (a
     * third is cut with "…") and the bar. Rows there would push out the line that matters, so the bar carries the detail
     * and the title already says how many are on the way, how fast and how long. Android 15 and older keep the rows in
     * their expandable big text.
     */
    const val ROWS_UNDER_PROGRESS_STYLE = false

    /**
     * The accent in every theme. From Android 12 it tints only the small icon (contrast-adjusted for the shade): action
     * text and the plain bar take the system's own accent unless the notification is colorized, and a colorized one
     * fills its whole background and can't be a Live Update. So the actions keep the system colour on purpose.
     */
    private const val LIME = 0xFFCCFF00.toInt()

    /** The Android 16 notification with a segmented bar. */
    private const val API_PROGRESS_STYLE = 36

    /** A tap opens one item's screen, the storage page, or Transfers. */
    private fun tapIntent(context: Context, n: DownloadNoticeModel.Notice): PendingIntent? {
        n.tapRoute?.let { return contentIntent(context, route = it) }
        val r = n.tapKey?.let { DownloadNoticeModel.routeOf(it) } ?: return contentIntent(context)
        return contentIntent(context, route = r.first + "/" + Uri.encode(r.second))
    }

    /**
     * The service's notification, from the model. While something downloads it asks for promotion (Live Updates,
     * API 36+) with a chip text. Never colorized, no RemoteViews, and the channel is IMPORTANCE_LOW (above MIN). The
     * segmented bar needs API 36; below it the same notification gets one plain bar and the rows as big text. The
     * lock screen shows the public version unless the user lets Android show everything.
     */
    fun ongoing(context: Context, n: DownloadNoticeModel.Notice): Notification {
        val b = NotificationCompat.Builder(context, CH_TRANSFERS)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setColor(LIME)
            .setContentTitle(n.title)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(context, n.publicTitle, n.publicText))
            .setContentIntent(tapIntent(context, n))
        n.boostText?.let { b.setSubText(it) }
        // Only while a download's own notification is up: a group summary with no children may be removed by Android,
        // and this one is the service's. The poster posts a child first and drops the group before the last child goes.
        if (n.grouped) b.setGroup(GROUP_DOWNLOADS).setGroupSummary(true)
        val segmented = n.showBar && Build.VERSION.SDK_INT >= API_PROGRESS_STYLE
        if (segmented) {
            val style = NotificationCompat.ProgressStyle()
            if (n.indeterminate) {
                style.setProgressSegments(
                    listOf(NotificationCompat.ProgressStyle.Segment(DownloadNoticeModel.SLOT_LEN).setColor(DownloadNoticeModel.TORRENT_DONE)),
                )
                style.setProgressIndeterminate(true)
            } else {
                val segs = n.slots.flatMap { it.segs }.map { NotificationCompat.ProgressStyle.Segment(it.length).setColor(it.color) }
                style.setProgressSegments(segs)
                // One progress value for the whole bar: every segment keeps its own colour instead of fading the ones ahead.
                style.setStyledByProgress(false)
                style.setProgress(n.progressMax)
            }
            b.setStyle(style)
            val shown = if (ROWS_UNDER_PROGRESS_STYLE) n.expandedText else n.text
            if (shown.isNotEmpty()) b.setContentText(shown)
        } else {
            if (n.text.isNotEmpty()) b.setContentText(n.text)
            if (n.showBar) b.setProgress(100, n.barPct.coerceAtLeast(0), n.barPct < 0)
            if (n.rows.isNotEmpty()) b.setStyle(NotificationCompat.BigTextStyle().bigText(n.expandedText))
        }
        // A group summary can't be promoted, so One per download has no Live Update chip while its children show.
        if (n.promote && !n.grouped) {
            b.setRequestPromotedOngoing(true)
            n.chip?.let { b.setShortCriticalText(it) }
        }
        // Pause all only when something runs, Resume all only when the user paused something. There is no stop button:
        // that lives in Settings, because this notification is the foreground service's and a stray tap must not stop it.
        if (n.pauseAll) b.addAction(0, DownloadNoticeText.PAUSE_ALL, serviceAction(context, MaglevTorrentService.ACTION_PAUSE_ALL, 1))
        if (n.resumeAll) b.addAction(0, DownloadNoticeText.RESUME_ALL, serviceAction(context, MaglevTorrentService.ACTION_RESUME_ALL, 2))
        // At most three actions: Stop boost only fits when Pause all and Resume all are not both showing.
        if (n.boostStoppable && !(n.pauseAll && n.resumeAll)) {
            b.addAction(0, DownloadNoticeText.STOP_BOOST, serviceAction(context, MaglevTorrentService.ACTION_STOP_BOOST, 4))
        }
        b.addAction(0, n.openLabel, contentIntent(context))
        return b.build()
    }

    /** `maglev-notice:<verb>:<key>`: the verb and the key ride in the data, so each button is its own PendingIntent. */
    private fun noticeAction(context: Context, action: String, verb: String, key: String): PendingIntent {
        val i = Intent(context, MaglevTorrentService::class.java).setAction(action).setData(MaglevTorrentService.noticeData(verb, key))
        // Request code from verb and key together: Pause can never be filled in as Cancel for the same download.
        return PendingIntent.getService(context, (verb + key).hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** A swipe on a followed notice: a "not now" that [NoticeDismissReceiver] remembers (a swipe grants no service start). */
    private fun dismissIntent(context: Context, key: String): PendingIntent {
        val i = Intent(context, NoticeDismissReceiver::class.java).setData(MaglevTorrentService.noticeData("dismiss", key))
        return PendingIntent.getBroadcast(context, ("dismiss" + key).hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /**
     * One followed download's own notice: silent, name, one line, one bar, Pause or Resume and Cancel. It never asks for
     * promotion (the summary holds the app's one Live Update chip) and the system removes it 30 minutes after its last
     * post if nobody renews it. The lock screen gets "1 download · 45%".
     */
    fun followed(context: Context, c: DownloadNoticeModel.Child, grouped: Boolean = false): Notification {
        val route = DownloadNoticeModel.routeOf(c.key)
        val tap = if (route != null) contentIntent(context, route = route.first + "/" + Uri.encode(route.second)) else contentIntent(context)
        val b = NotificationCompat.Builder(context, CH_TRANSFERS)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setColor(LIME)
            .setContentTitle(c.title)
            .setContentText(c.text)
            // Only Android 14+ lets people swipe an ongoing notice away; older phones would have no way to hide it.
            .setOngoing(Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(context, c.publicText, ""))
            .setContentIntent(tap)
            .setDeleteIntent(dismissIntent(context, c.key))
            .setTimeoutAfter(NoticePoster.CHILD_TIMEOUT_MS)
        if (grouped) b.setGroup(GROUP_DOWNLOADS)
        if (Build.VERSION.SDK_INT >= API_PROGRESS_STYLE) {
            val style = NotificationCompat.ProgressStyle()
            if (c.pct < 0) {
                // Size unknown: a moving bar in the item's own colour.
                val color = c.slot.segs.first().color.takeIf { it != DownloadNoticeModel.TRACK } ?: DownloadNoticeModel.LINK_DONE
                style.setProgressSegments(listOf(NotificationCompat.ProgressStyle.Segment(DownloadNoticeModel.SLOT_LEN).setColor(color)))
                style.setProgressIndeterminate(true)
            } else {
                style.setProgressSegments(c.slot.segs.map { NotificationCompat.ProgressStyle.Segment(it.length).setColor(it.color) })
                style.setStyledByProgress(false)
                style.setProgress(DownloadNoticeModel.SLOT_LEN)
            }
            b.setStyle(style)
        } else {
            b.setProgress(100, c.pct.coerceAtLeast(0), c.pct < 0)
        }
        when (c.action) {
            DownloadNoticeModel.ChildAction.RESUME ->
                b.addAction(NotificationCompat.Action.Builder(0, DownloadNoticeText.RESUME, noticeAction(context, MaglevTorrentService.ACTION_NOTICE_RESUME, "resume", c.key)).build())
            DownloadNoticeModel.ChildAction.PAUSE ->
                b.addAction(NotificationCompat.Action.Builder(0, DownloadNoticeText.PAUSE, noticeAction(context, MaglevTorrentService.ACTION_NOTICE_PAUSE, "pause", c.key)).build())
            DownloadNoticeModel.ChildAction.NONE -> Unit
        }
        // On a locked phone Cancel asks for the unlock first (Android 12+); below that the hint is ignored.
        b.addAction(
            NotificationCompat.Action.Builder(0, DownloadNoticeText.CANCEL, noticeAction(context, MaglevTorrentService.ACTION_NOTICE_CANCEL, "cancel", c.key))
                .setAuthenticationRequired(true)
                .build(),
        )
        return b.build()
    }

    /** What shows on the lock screen when the user hides sensitive content: no names, rows or buttons. */
    private fun publicVersion(context: Context, title: String, text: String): Notification {
        val b = NotificationCompat.Builder(context, CH_TRANSFERS)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setColor(LIME)
            .setContentTitle(title)
            .setSilent(true)
            .setShowWhen(false)
        if (text.isNotEmpty()) b.setContentText(text)
        return b.build()
    }

    /**
     * The one notification with the one sound, when a batch is over. A single file opens itself ([openFile], built
     * when it finished); more than one opens Transfers. Replaces the one still showing and sounds again.
     */
    fun batchDone(context: Context, done: DownloadBatch.Done, openFile: PendingIntent?): Notification {
        val names = done.saved.map { it.name }
        val single = done.saved.size == 1 && done.stopped == 0 && done.paused == 0
        val title = DownloadNoticeText.batchTitle(names, done.stopped, done.paused)
        val allSaved = done.stopped == 0 && done.paused == 0
        val b = NotificationCompat.Builder(context, CH_COMPLETED)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setColor(LIME)
            .setContentTitle(title)
            .setContentText(DownloadNoticeText.batchText(names, done.saved.firstOrNull()?.size ?: 0L, single))
            // Sounds every time: a new batch replaces the old notice in place and must be heard again.
            .setOnlyAlertOnce(false)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CH_COMPLETED)
                    .setSmallIcon(R.drawable.ic_tile_maglev)
                    .setColor(LIME)
                    .setContentTitle(DownloadNoticeText.batchPublic(done.saved.size, allSaved))
                    .build(),
            )
        val first = done.saved.firstOrNull()
        val route = if (done.saved.size == 1) first?.key?.let { DownloadNoticeModel.routeOf(it) } else null
        val tap = if (route != null) contentIntent(context, route = route.first + "/" + Uri.encode(route.second)) else contentIntent(context)
        b.setContentIntent(tap)
        if (names.size > 1) {
            val inbox = NotificationCompat.InboxStyle().setBigContentTitle(title)
            names.take(DownloadNoticeText.BATCH_LINES).forEach { inbox.addLine(it) }
            if (names.size > DownloadNoticeText.BATCH_LINES) inbox.setSummaryText(DownloadNoticeText.moreRow(names.size - DownloadNoticeText.BATCH_LINES))
            b.setStyle(inbox)
        }
        b.addAction(0, DownloadNoticeText.OPEN, if (single && openFile != null) openFile else contentIntent(context))
        return b.build()
    }

    /** Opens one file with the system viewer. The grant flag lets the viewer read the FileProvider/SAF URI. */
    fun openFileAction(context: Context, torrentId: String, uri: Uri, mime: String): PendingIntent {
        // setClipData is a void Java setter, so it can't sit in a builder chain.
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            clipData = ClipData.newRawUri("", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return PendingIntent.getActivity(
            context, 20 + (torrentId.hashCode() and 0xFFFF), intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /**
     * A note about one finished file (its subtitles couldn't be placed). The finish itself was told by the batch's
     * one sound, so this stays quiet. Two or more showing at once get a group summary.
     */
    /** The id of [notifyNote]'s notice for a download, so removing the download can take it away. */
    fun noteId(id: String): Int = 5000 + (id.hashCode() and 0xFFFF)

    fun notifyNote(context: Context, id: String, name: String, openFile: PendingIntent?, note: String) {
        val nid = noteId(id)
        val b = NotificationCompat.Builder(context, CH_COMPLETED)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setContentTitle(name)
            .setContentText(note)
            .setSilent(true)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setGroup(GROUP_COMPLETED)
            .setContentIntent(contentIntent(context, id))
        if (openFile != null) b.addAction(0, "Open", openFile)
        post(context, nid, b.build())
        postCompletedSummary(context, nid, name)
    }

    private fun postCompletedSummary(context: Context, newId: Int, newName: String) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // The notify() above may not be in activeNotifications yet, so count the others and add this one.
            val others = nm.activeNotifications.filter {
                it.notification.group == GROUP_COMPLETED && it.id != ID_COMPLETED_SUMMARY && it.id != newId
            }
            if (others.isEmpty()) return
            val names = others.mapNotNull { it.notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() } + newName
            val count = others.size + 1
            val inbox = NotificationCompat.InboxStyle().setBigContentTitle(CompletionPolicy.summaryTitle(count))
            names.take(5).forEach { inbox.addLine(it) }
            if (names.size > 5) inbox.setSummaryText("+${names.size - 5} more")
            post(
                context, ID_COMPLETED_SUMMARY,
                NotificationCompat.Builder(context, CH_COMPLETED)
                    .setSmallIcon(R.drawable.ic_tile_maglev)
                    .setContentTitle(CompletionPolicy.summaryTitle(count))
                    .setContentText(names.joinToString(", "))
                    .setStyle(inbox)
                    .setGroup(GROUP_COMPLETED)
                    .setGroupSummary(true)
                    .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_STATUS)
                    .setContentIntent(contentIntent(context))
                    .build(),
            )
        } catch (_: Exception) {
            // The summary is cosmetic. Never let it break completion handling.
        }
    }

    /** Opens the system settings page for a channel, or the app notification page below API 26. Null on success. */
    fun openChannelSettings(context: Context, channel: String): String? {
        ensureChannels(context)
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .putExtra(Settings.EXTRA_CHANNEL_ID, channel)
        } else {
            // Literals of Settings.ACTION_APP_NOTIFICATION_SETTINGS and EXTRA_APP_PACKAGE (both API 26).
            Intent("android.settings.APP_NOTIFICATION_SETTINGS").putExtra("android.provider.extra.APP_PACKAGE", context.packageName)
        }
        return try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            null
        } catch (e: Exception) {
            e.message ?: "Notification settings are not available"
        }
    }

    fun notifyTimeout(context: Context) {
        post(
            context, ID_TIMEOUT,
            NotificationCompat.Builder(context, CH_COMPLETED)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle("Paused after 6 hours in the background. Open Maglev to continue.")
                .setAutoCancel(true)
                .setContentIntent(contentIntent(context))
                .build(),
        )
    }

    /** Background-start refused for a schedule resume. */
    fun notifyScheduleReady(context: Context) {
        post(
            context, ID_SCHEDULE_READY,
            NotificationCompat.Builder(context, CH_REMINDERS)
                .setSmallIcon(R.drawable.ic_tile_maglev)
                .setContentTitle("Scheduled downloads are ready")
                .setContentText("Tap to start them.")
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setContentIntent(serviceStart(context, MaglevTorrentService.ACTION_SCHEDULE_RESUME, 10))
                .build(),
        )
    }

    /** Background-start refused for a feed drain. One notification per rule. */
    fun notifyFeedMatches(context: Context, ruleId: String, ruleName: String, count: Int) {
        post(
            context, 6000 + (ruleId.hashCode() and 0xFFFF),
            NotificationCompat.Builder(context, CH_REMINDERS)
                .setSmallIcon(R.drawable.ic_tile_maglev)
                .setContentTitle("$count new from $ruleName")
                .setContentText("Tap to download.")
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setContentIntent(serviceStart(context, MaglevTorrentService.ACTION_DRAIN_FEED_ADDS, 11))
                .build(),
        )
    }

    const val ID_STORAGE_FULL = 4104
    const val ID_SD_REMOVED = 4105
    const val ID_CONTINUE = 4106
    const val ID_NEEDS_LINK = 4107
    /** The debrid wait worker while it holds a round or its downloads in the foreground. */
    const val ID_DEBRID_WORK = 4108
    const val GROUP_ERRORS = "maglev_errors"
    const val ID_ERRORS_SUMMARY = 4998

    /** "Storage full · 2 downloads paused" and "SD card removed · 2 downloads paused". Tap opens the app. */
    fun notifyStorage(context: Context, id: Int, title: String) {
        post(
            context, id,
            NotificationCompat.Builder(context, CH_REMINDERS)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(title)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setContentIntent(contentIntent(context, route = if (id == ID_STORAGE_FULL) "free-space" else null))
                .build(),
        )
    }

    /** The background start was not possible. Tapping opens the app, which starts the service. */
    fun notifyContinue(context: Context, count: Int) {
        post(
            context, ID_CONTINUE,
            NotificationCompat.Builder(context, CH_REMINDERS)
                .setSmallIcon(R.drawable.ic_tile_maglev)
                .setContentTitle(com.maglev.engine.RestartEntryPolicy.reminderTitle(count))
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setContentIntent(contentIntent(context))
                .build(),
        )
    }

    /**
     * Link downloads that lost their link after a restart. A normal, dismissible notification (not the foreground
     * one). Tapping opens the app on Transfers, where each download offers a new link. Same id, so the count updates in place.
     */
    fun notifyNeedsLink(context: Context, count: Int) {
        val title = if (count == 1) "1 download needs a new link" else "$count downloads need a new link"
        post(
            context, ID_NEEDS_LINK,
            NotificationCompat.Builder(context, CH_REMINDERS)
                .setSmallIcon(R.drawable.ic_tile_maglev)
                .setContentTitle(title)
                .setContentText("Open Maglev to paste the link again.")
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setContentIntent(contentIntent(context))
                .build(),
        )
    }

    /** "{name} stopped: {message}" on the Completed channel, grouped. Tap opens the torrent. */
    fun notifyTorrentError(context: Context, id: String, title: String) {
        val nid = 7000 + (id.hashCode() and 0xFFFF)
        post(
            context, nid,
            NotificationCompat.Builder(context, CH_COMPLETED)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(title)
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_ERROR)
                .setGroup(GROUP_ERRORS)
                .setContentIntent(contentIntent(context, id))
                .build(),
        )
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val count = nm.activeNotifications.count {
                it.notification.group == GROUP_ERRORS && it.id != ID_ERRORS_SUMMARY && it.id != nid
            } + 1
            if (count < 2) return
            post(
                context, ID_ERRORS_SUMMARY,
                NotificationCompat.Builder(context, CH_COMPLETED)
                    .setSmallIcon(android.R.drawable.stat_sys_warning)
                    .setContentTitle("$count downloads stopped")
                    .setGroup(GROUP_ERRORS)
                    .setGroupSummary(true)
                    .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                    .setAutoCancel(true)
                    .setContentIntent(contentIntent(context))
                    .build(),
            )
        } catch (_: Exception) {
            // The summary is cosmetic.
        }
    }

    /**
     * Notification id of a debrid job's stop, stable per job so it updates in place and can be cleared. Its own band,
     * far above the others (the fixed 4xxx ids and the hashed ones from 5000 up to 8000 + 0xFFFF), so a debrid alert
     * never replaces a finished download, a feed match, a torrent error, a watch or a video-site notice.
     */
    fun debridId(jobId: String): Int = DEBRID_ID_BASE + (jobId.hashCode() and 0xFFFF)
    private const val DEBRID_ID_BASE = 0x0100_0000

    /**
     * "TorBox: {name}" with the status line, when a debrid job stops and needs you (choose files, account full, signed
     * out, couldn't fetch). Same channel as the other alerts. Tap opens the job's page.
     */
    fun notifyDebridStopped(context: Context, jobId: String, title: String, text: String): Boolean =
        post(
            context, debridId(jobId),
            NotificationCompat.Builder(context, CH_COMPLETED)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setContentIntent(contentIntent(context, route = "debrid/" + Uri.encode(jobId)))
                .build(),
        )

    fun cancel(context: Context, id: Int) {
        try {
            NotificationManagerCompat.from(context).cancel(id)
        } catch (_: Exception) {
        }
    }

    /** True when the notification was handed to the system (notifications allowed, permission granted). */
    internal fun post(context: Context, id: Int, n: Notification): Boolean {
        return try {
            ensureChannels(context)
            val nm = NotificationManagerCompat.from(context)
            if (nm.areNotificationsEnabled()) {
                nm.notify(id, n)
                true
            } else {
                false
            }
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS not granted
            false
        }
    }
}
