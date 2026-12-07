package com.ogu.notification.push

import com.ogu.shared.error.BusinessException
import com.ogu.shared.error.ErrorCode
import org.bouncycastle.jce.ECNamedCurveTable
import java.net.URI
import java.util.Base64

/** Do not include submitted endpoints or key material in validation messages. */
object PushValidation {
    fun endpoint(value: String) {
        val uri = runCatching { URI(value) }.getOrNull() ?: invalid()
        val host = uri.host?.lowercase() ?: invalid()
        val allowed = host in HOSTS || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com")
        val plainAuthority =
            uri.rawUserInfo == null && uri.port == -1 &&
                uri.rawAuthority.equals(host, ignoreCase = true) && uri.rawFragment == null
        if (value.length > 2048 || uri.scheme != "https") invalid()
        if (!allowed || !plainAuthority) invalid()
    }

    fun keys(
        publicKey: String,
        auth: String,
    ) {
        publicKey(publicKey)
        decode(auth, 16)
    }

    fun publicKey(value: String) {
        val bytes = decode(value, 65)
        if (bytes[0] != 4.toByte()) invalid()
        val valid =
            runCatching {
                val point = ECNamedCurveTable.getParameterSpec("secp256r1").curve.decodePoint(bytes)
                !point.isInfinity && point.isValid
            }.getOrDefault(false)
        if (!valid) invalid()
    }

    fun decode(
        value: String,
        size: Int,
    ): ByteArray {
        if (value.length > 128 || !BASE64URL.matches(value)) invalid()
        val decoded = runCatching { Base64.getUrlDecoder().decode(value) }.getOrNull() ?: invalid()
        if (decoded.size != size) invalid()
        return decoded
    }

    private fun invalid(): Nothing = throw BusinessException(ErrorCode.INVALID_REQUEST)

    private val BASE64URL = Regex("[A-Za-z0-9_-]+={0,2}")
    private val HOSTS = setOf("fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com")
}
