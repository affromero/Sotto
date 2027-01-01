package fm.sotto.app

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import fm.sotto.app.ui.SottoTheme
import fm.sotto.app.ui.legal.PrivacyLegal
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NoticeComparisonTest {
    @get:Rule val compose = createComposeRule()

    @Test fun readerVersion() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val version = requireNotNull(InstrumentationRegistry.getArguments().getString("readerVersion"))
        val coordinate = "com.google.zxing:core:$version|core-$version.jar"
        compose.setContent { SottoTheme(false) { PrivacyLegal {} } }
        compose.onNodeWithText("Read license notices").performScrollTo().performClick()
        val matcher = hasText(coordinate, substring = true)
        compose.waitUntil(20_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
        val text = compose.onNode(matcher)
        val viewport = compose.onNode(hasScrollAction() and hasAnyDescendant(matcher))
        val layouts = mutableListOf<TextLayoutResult>()
        text.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { check(it(layouts)) }
        val layout = layouts.single()
        val offset = layout.layoutInput.text.text.indexOf(coordinate)
        check(offset >= 0)
        val line = layout.getLineForOffset(offset)
        val midpoint = (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f

        fun distance(): Float {
            val panel = viewport.fetchSemanticsNode()
            val y = text.fetchSemanticsNode().positionInRoot.y + midpoint
            return y - panel.positionInRoot.y - panel.size.height / 2f
        }

        val delta = distance()
        viewport.performSemanticsAction(SemanticsActions.ScrollBy) { check(it(0f, delta)) }
        compose.waitForIdle()
        SystemClock.sleep(800)
        compose.waitForIdle()
        val residual = distance()
        check(kotlin.math.abs(residual) < 3f) { "Reader line was off center by $residual pixels" }
        val file = File(instrumentation.targetContext.filesDir, "notice.png")
        val bitmap = viewport.captureToImage().asAndroidBitmap()
        file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
