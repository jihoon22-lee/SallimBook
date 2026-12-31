package io.github.jihoon22lee.sallimbook

import android.content.Intent
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Capacitor quietly opens the file picker instead when one of its two needs is missing. */
@RunWith(AndroidJUnit4::class)
class PhotoCaptureTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun aCameraAppIsVisible() {
        assertNotNull(Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(context.packageManager))
    }

    @Test fun theCameraAppCanBeHandedAPlaceForThePhoto() {
        val photo = File.createTempFile("JPEG_", ".jpg", context.getExternalFilesDir(Environment.DIRECTORY_PICTURES))
        try {
            val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", photo)
            context.contentResolver.openOutputStream(uri).use { requireNotNull(it).write(1) }
            assertEquals(1L, photo.length())
        } finally {
            photo.delete()
        }
    }
}
