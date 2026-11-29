package com.duallink.gcs;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** At power-on: start the radio bridge, so Chrome or this app only has to be opened. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(final Context ctx, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        final PendingResult pr = goAsync();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    if (!Bridge.running()) Bridge.start(ctx.getApplicationContext());
                } finally {
                    pr.finish();
                }
            }
        }).start();
    }
}
