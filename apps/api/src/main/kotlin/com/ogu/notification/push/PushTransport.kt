package com.ogu.notification.push

import jakarta.annotation.PreDestroy
import nl.martijndwars.webpush.AbstractPushService
import nl.martijndwars.webpush.Encoding
import nl.martijndwars.webpush.Notification
import org.springframework.stereotype.Component
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

interface PushTransport {
    fun send(
        subscription: PushSubscription,
        payload: ByteArray,
    ): Int
}

/** This subclass only encrypts. It has no library HTTP client or network thread. */
internal class EncryptedPushRequest(
    settings: PushSettings,
    privateKey: String,
) : AbstractPushService<EncryptedPushRequest>(settings.publicKey, privateKey, settings.subject) {
    fun prepare(
        subscription: PushSubscription,
        payload: ByteArray,
    ): nl.martijndwars.webpush.HttpRequest {
        PushValidation.endpoint(subscription.endpoint)
        PushValidation.keys(subscription.p256dh, subscription.auth)
        return prepareRequest(
            Notification(subscription.endpoint, subscription.p256dh, subscription.auth, payload, 3600),
            Encoding.AES128GCM,
        )
    }
}

@Component
class JdkPushTransport(
    private val settings: PushSettings,
) : PushTransport {
    private val clientDelegate =
        lazy {
            HttpClient
                .newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(Duration.ofSeconds(3))
                .build()
        }
    private val client by clientDelegate
    private val encryption by lazy { settings.encryption() }

    override fun send(
        subscription: PushSubscription,
        payload: ByteArray,
    ): Int {
        val encrypted = encryption.prepare(subscription, payload)
        PushValidation.endpoint(encrypted.url)
        val request =
            HttpRequest
                .newBuilder(URI(encrypted.url))
                .timeout(Duration.ofSeconds(5))
                .POST(HttpRequest.BodyPublishers.ofByteArray(encrypted.body))
        encrypted.headers.forEach { (name, value) -> request.header(name, value) }
        return client.send(request.build(), HttpResponse.BodyHandlers.discarding()).statusCode()
    }

    @PreDestroy
    fun close() {
        if (clientDelegate.isInitialized()) client.close()
    }
}
