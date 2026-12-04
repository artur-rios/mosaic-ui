package com.arturrios.mosaic.google

import android.app.Activity
import android.os.CancellationSignal
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import java.util.concurrent.Executor

@InvokeArg
class SignInArgs {
    /** The web client's id: Google issues the ID token for it, which is the audience the server's Heimdall accepts. */
    lateinit var serverClientId: String

    /** The app's nonce for this attempt, which the ID token carries. */
    lateinit var nonce: String
}

/**
 * Google Sign-In (UC-03) through Credential Manager's "Sign in with Google" sheet: the person picks a Google account
 * on the device, and the plugin answers the Google ID token, bound to the app's nonce, or rejects with the code
 * `cancelled` when the person closed the sheet, `failed` for anything else. The token is passed on, never kept or
 * logged.
 */
@TauriPlugin
class GoogleSignInPlugin(private val activity: Activity) : Plugin(activity) {
    private val credentials = CredentialManager.create(activity)

    /** Credential Manager's answer is only handed on, so it is handled on the thread it arrives on. */
    private val direct = Executor { it.run() }

    @Command
    fun signIn(invoke: Invoke) {
        val args = invoke.parseArgs(SignInArgs::class.java)
        val option = GetSignInWithGoogleOption.Builder(args.serverClientId).setNonce(args.nonce).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        credentials.getCredentialAsync(
            activity,
            request,
            CancellationSignal(),
            direct,
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                override fun onResult(result: GetCredentialResponse) {
                    val credential = result.credential
                    if (credential !is CustomCredential ||
                        credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                    ) {
                        invoke.reject("Android answered with another kind of credential.", "failed")
                        return
                    }
                    try {
                        val idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken
                        invoke.resolve(JSObject().put("idToken", idToken))
                    } catch (error: GoogleIdTokenParsingException) {
                        invoke.reject("Google's answer could not be read.", "failed")
                    }
                }

                override fun onError(e: GetCredentialException) {
                    // The type alone: Credential Manager's messages are not the app's to show.
                    if (e is GetCredentialCancellationException) {
                        invoke.reject("Google sign-in was cancelled.", "cancelled")
                    } else {
                        invoke.reject("Google sign-in failed (${e.javaClass.simpleName}).", "failed")
                    }
                }
            },
        )
    }
}
