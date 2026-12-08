package de.labtoso.musik

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger

/**
 * Streyn as a Glyph Toy on Phone (3) and Phone (4a) Pro. The phone binds this service while the user has
 * picked "Streyn" in its Glyph Toys (on the 4a Pro: Settings → Glyph Interface → Flip to Glyph →
 * Always-on Glyph Toy). While bound, GlyphLights draws what plays on the matrix, also with the screen off,
 * which Nothing does not allow for an app drawing on its own.
 */
class GlyphToyService : Service() {
    // the phone sends button and always-on events here: draw the current state again, no answer needed
    private val messenger = Messenger(object : Handler(Looper.getMainLooper()) {
        override fun handleMessage(msg: Message) {
            if (msg.what == com.nothing.ketchum.GlyphToy.MSG_GLYPH_TOY) GlyphLights.toyEvent() else super.handleMessage(msg)
        }
    })

    override fun onBind(intent: Intent?): IBinder {
        GlyphLights.toyBound(applicationContext)
        return messenger.binder
    }

    override fun onUnbind(intent: Intent?): Boolean {
        GlyphLights.toyUnbound()
        return false
    }
}
