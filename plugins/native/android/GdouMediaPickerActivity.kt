package cn.edu.gdou.schedule

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Zero-permission Android SAF image picker proxy Activity (ACTION_OPEN_DOCUMENT).
 * Requires ZERO READ_EXTERNAL_STORAGE / READ_MEDIA_IMAGES permissions.
 */
class GdouMediaPickerActivity : Activity() {
  companion object {
    private const val REQ_CODE_PICK = 42021
    private val pendingLatchRef = AtomicReference<CountDownLatch?>(null)
    @Volatile
    private var pendingResultJson: String = """{"ok":false,"cancelled":true}"""

    private fun finishPending(resultJson: String) {
      pendingResultJson = resultJson
      pendingLatchRef.getAndSet(null)?.countDown()
    }

    fun pickImageBlocking(context: Context): String {
      val latch = CountDownLatch(1)
      if (!pendingLatchRef.compareAndSet(null, latch)) {
        return """{"ok":false,"error":"相册选择器已在打开中"}"""
      }
      pendingResultJson = """{"ok":false,"cancelled":true}"""
      try {
        val intent = Intent(context, GdouMediaPickerActivity::class.java).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        latch.await(90, TimeUnit.SECONDS)
      } catch (err: Throwable) {
        pendingResultJson = JSONObject()
          .put("ok", false)
          .put("error", err.message ?: "无法调起系统相册")
          .toString()
      } finally {
        pendingLatchRef.compareAndSet(latch, null)
      }
      return pendingResultJson
    }
  }

  private var resultDispatched = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState != null) {
      return
    }
    try {
      val pickIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
      }
      @Suppress("DEPRECATION")
      startActivityForResult(pickIntent, REQ_CODE_PICK)
    } catch (err: Throwable) {
      resultDispatched = true
      finishPending(
        JSONObject()
          .put("ok", false)
          .put("error", err.message ?: "无法调起系统相册")
          .toString()
      )
      finish()
    }
  }

  override fun onDestroy() {
    super.onDestroy()
    if (isFinishing && !resultDispatched) {
      resultDispatched = true
      finishPending("""{"ok":false,"cancelled":true}""")
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == REQ_CODE_PICK) {
      resultDispatched = true
      val pickedUri = if (resultCode == RESULT_OK) data?.data else null
      if (pickedUri != null) {
        try {
          val dir = File(filesDir, "gdou-wallpaper")
          if (!dir.exists()) dir.mkdirs()
          val outFile = File(dir, "custom-bg-${System.currentTimeMillis()}.jpg")
          val input = contentResolver.openInputStream(pickedUri)
            ?: throw IllegalStateException("无法读取所选图片文件流")
          input.use { stream ->
            outFile.outputStream().use { output ->
              stream.copyTo(output)
            }
          }
          if (!outFile.exists() || outFile.length() <= 0L) {
            outFile.delete()
            throw IllegalStateException("所选图片内容为空")
          }
          dir.listFiles()?.forEach { old ->
            if (old.name != outFile.name && old.name.startsWith("custom-bg-")) {
              old.delete()
            }
          }
          finishPending(
            JSONObject()
              .put("ok", true)
              .put("uri", "file://" + outFile.absolutePath)
              .toString()
          )
        } catch (err: Throwable) {
          finishPending(
            JSONObject()
              .put("ok", false)
              .put("error", err.message ?: "复制背景图失败")
              .toString()
          )
        }
      } else {
        finishPending(JSONObject().put("ok", false).put("cancelled", true).toString())
      }
      finish()
    }
  }
}
