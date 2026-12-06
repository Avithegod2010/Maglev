package com.maglev.engine.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.maglev.engine.EngineHost

/**
 * The delete intent of a followed download's notification. A swipe doesn't let a notification start a background
 * service, so this is a receiver. It marks the key as "not now" and asks for a poll, so the summary counts the
 * download again within a second.
 */
class NoticeDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val (verb, key) = MaglevTorrentService.parseNotice(intent.data) ?: return
        if (verb != "dismiss") return
        NoticeFollow.dismiss(key)
        EngineHost.pollNow()
    }
}
