mod stabilize;
mod mblur;
mod depth;
mod collect;
mod scenes;
mod mcp;
mod assistant;
mod rife;
mod upscale;
mod voice_clean;
mod piper;
mod translation;
mod matte;
mod sam2;
mod migan;
mod stems;
mod media_server;
mod reframe;
mod multicam_sync;
mod record;
mod bookmarks;
mod flow;
mod cache;

pub fn mcp_stdio() { mcp::serve_stdio() }

use media_server::MediaServer;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

// Speech models people can pick for auto captions (whisper.cpp ggml files, downloaded on first use).
const MODELS: [&str; 4] = ["small", "large-v3-turbo-q5_0", "large-v3-turbo", "large-v3-q5_0"];
const MODEL_BASE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const IMAGE_EXT: [&str; 6] = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];

#[derive(Default)]
struct AppState {
    job: Arc<Mutex<Option<Child>>>,
    job_lock: Mutex<()>,
    #[cfg(all(target_os = "macos", feature = "mas"))]
    whisper_cancel: Arc<std::sync::atomic::AtomicBool>,
    media_proxy: Mutex<Option<MediaProxyJob>>,
    multicam_sync: Mutex<()>,
    dirs: Mutex<HashMap<u32, PathBuf>>,
    next: Mutex<u32>,
}

type R<T> = Result<T, String>;
fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AppleCred {
    id_token: String,
    email: Option<String>,
    given_name: Option<String>,
    family_name: Option<String>,
}

// Authentication Services UI is presented by the native iOS window. The iOS
// implementation is kept in a dedicated module so desktop builds need no APIs.
#[tauri::command]
async fn apple_sign_in(app: AppHandle, nonce: String) -> Result<AppleCred, String> {
    #[cfg(target_os = "ios")]
    { ios_auth::apple_sign_in(app, nonce).await }
    #[cfg(not(target_os = "ios"))]
    { let _ = (app, nonce); Err("unsupported".into()) }
}

#[tauri::command]
async fn web_auth(app: AppHandle, url: String, scheme: String) -> Result<String, String> {
    #[cfg(target_os = "ios")]
    { ios_auth::web_auth(app, url, scheme).await }
    #[cfg(not(target_os = "ios"))]
    { let _ = (app, url, scheme); Err("unsupported".into()) }
}

#[tauri::command]
async fn passkey_register(app: AppHandle, options: Value) -> Result<Value, String> {
    #[cfg(target_os = "ios")]
    { ios_auth::passkey_register(app, options).await }
    #[cfg(not(target_os = "ios"))]
    { let _ = (app, options); Err("unsupported".into()) }
}

#[tauri::command]
async fn passkey_assert(app: AppHandle, options: Value) -> Result<Value, String> {
    #[cfg(target_os = "ios")]
    { ios_auth::passkey_assert(app, options).await }
    #[cfg(not(target_os = "ios"))]
    { let _ = (app, options); Err("unsupported".into()) }
}

#[cfg(target_os = "ios")]
mod ios_auth {
    use super::{AppleCred, Value};
    use serde_json::json;
    use block2::RcBlock;
    use objc2::define_class;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{msg_send, AnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_authentication_services::*;
    use objc2_foundation::{NSArray, NSError, NSString, NSURL};
    use objc2_foundation::NSData;
    use objc2_ui_kit::{UIApplication, UIWindow, UIWindowScene};
    use std::sync::mpsc;
    use std::{cell::RefCell, collections::HashMap};
    use tauri::AppHandle;

    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

    fn b64u(bytes: &[u8]) -> String {
        let mut out = String::with_capacity((bytes.len() * 4 + 2) / 3);
        for chunk in bytes.chunks(3) {
            let n = ((chunk[0] as u32) << 16)
                | ((chunk.get(1).copied().unwrap_or(0) as u32) << 8)
                | chunk.get(2).copied().unwrap_or(0) as u32;
            out.push(B64[((n >> 18) & 63) as usize] as char);
            out.push(B64[((n >> 12) & 63) as usize] as char);
            if chunk.len() > 1 { out.push(B64[((n >> 6) & 63) as usize] as char); }
            if chunk.len() > 2 { out.push(B64[(n & 63) as usize] as char); }
        }
        out
    }

    fn decode_b64(value: &str) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(value.len() * 3 / 4);
        let mut acc = 0u32;
        let mut bits = 0;
        for byte in value.bytes().filter(|b| *b != b'=') {
            let digit = match byte {
                b'A'..=b'Z' => byte - b'A', b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52, b'-' | b'+' => 62, b'_' | b'/' => 63,
                _ => return Err("invalid base64 credential field".into()),
            };
            acc = (acc << 6) | digit as u32;
            bits += 6;
            if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); }
        }
        if bits >= 6 || (bits > 0 && (acc & ((1 << bits) - 1)) != 0) {
            return Err("invalid base64 credential field".into());
        }
        Ok(out)
    }

    fn field<'a>(value: &'a serde_json::Value, name: &str) -> Result<&'a str, String> {
        value.get(name).and_then(serde_json::Value::as_str).ok_or_else(|| format!("missing {name}"))
    }

    fn data(bytes: &[u8]) -> Retained<NSData> { NSData::with_bytes(bytes) }

    /// Window the Apple / web-auth sheets anchor to: a foreground scene's key
    /// window first, then any scene window, then any application window.
    fn key_window() -> Option<Retained<UIWindow>> {
        unsafe {
            let app: Retained<UIApplication> = msg_send![UIApplication::class(), sharedApplication];
            let scenes = app.connectedScenes().allObjects();
            for i in 0..scenes.count() {
                let Ok(scene) = scenes.objectAtIndex(i).downcast::<UIWindowScene>() else { continue };
                if let Some(window) = scene.keyWindow() {
                    return Some(window);
                }
                if let Some(window) = scene.windows().firstObject() {
                    return Some(window);
                }
            }
            None
        }
    }

    struct SignInIvars {
        tx: std::sync::Mutex<Option<mpsc::Sender<Result<AppleCred, String>>>>,
        controller: std::sync::Mutex<Option<Retained<ASAuthorizationController>>>,
    }

    struct PasskeyIvars {
        tx: std::sync::Mutex<Option<mpsc::Sender<Result<Value, String>>>>,
        controller: std::sync::Mutex<Option<Retained<ASAuthorizationController>>>,
    }

    thread_local! {
        static PASSKEY_DELEGATES: RefCell<HashMap<usize, Retained<PasskeyDelegate>>> = RefCell::new(HashMap::new());
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "MaqtoPasskeyDelegate"]
        #[ivars = PasskeyIvars]
        struct PasskeyDelegate;

        unsafe impl NSObjectProtocol for PasskeyDelegate {}

        unsafe impl ASAuthorizationControllerDelegate for PasskeyDelegate {
            #[unsafe(method(authorizationController:didCompleteWithAuthorization:))]
            fn _did_complete(&self, _controller: &ASAuthorizationController, authorization: &ASAuthorization) {
                let result = unsafe { passkey_credential(authorization) };
                finish_passkey(self.ivars(), result);
                release_passkey_delegate(self);
            }

            #[unsafe(method(authorizationController:didCompleteWithError:))]
            fn _did_fail(&self, _controller: &ASAuthorizationController, error: &NSError) {
                let result = if error.code() == ASAuthorizationError::Canceled.0 { Err("cancelled".into()) }
                    else { Err(format!("passkey error {}: {}", error.code(), error.localizedDescription())) };
                finish_passkey(self.ivars(), result);
                release_passkey_delegate(self);
            }
        }

        unsafe impl ASAuthorizationControllerPresentationContextProviding for PasskeyDelegate {
            #[unsafe(method(presentationAnchorForAuthorizationController:))]
            fn _anchor(&self, _controller: &ASAuthorizationController) -> *mut UIWindow {
                let window = key_window().unwrap_or_else(|| unsafe { UIWindow::new(MainThreadMarker::new_unchecked()) });
                Retained::autorelease_return(window)
            }
        }
    );

    fn finish_passkey(ivars: &PasskeyIvars, result: Result<Value, String>) {
        if let Ok(mut slot) = ivars.tx.lock() { if let Some(tx) = slot.take() { let _ = tx.send(result); } }
    }

    fn release_passkey_delegate(delegate: &PasskeyDelegate) {
        let Some(_keep_alive) = (unsafe { Retained::retain(delegate as *const PasskeyDelegate as *mut PasskeyDelegate) }) else { return };
        if let Ok(mut slot) = delegate.ivars().controller.lock() { slot.take(); }
        let key = delegate as *const PasskeyDelegate as usize;
        PASSKEY_DELEGATES.with(|delegates| { delegates.borrow_mut().remove(&key); });
    }

    unsafe fn passkey_credential(authorization: &ASAuthorization) -> Result<Value, String> {
        let credential = authorization.credential();
        if let Ok(reg) = credential.clone().downcast::<ASAuthorizationPlatformPublicKeyCredentialRegistration>() {
            let id = reg.credentialID();
            let client = reg.rawClientDataJSON();
            let attestation = ASAuthorizationPublicKeyCredentialRegistration::rawAttestationObject(&*reg)
                .ok_or_else(|| "missing attestation object".to_string())?;
            let id = b64u(&id.to_vec());
            return Ok(json!({"id":id,"rawId":id,"type":"public-key","authenticatorAttachment":"platform","clientExtensionResults":{},"response":{"clientDataJSON":b64u(&client.to_vec()),"attestationObject":b64u(&attestation.to_vec()),"transports":["internal","hybrid"]}}));
        }
        let assertion = credential.downcast::<ASAuthorizationPlatformPublicKeyCredentialAssertion>()
            .map_err(|_| "unsupported passkey credential".to_string())?;
        let id = assertion.credentialID();
        let client = assertion.rawClientDataJSON();
        let auth_data = ASAuthorizationPublicKeyCredentialAssertion::rawAuthenticatorData(&*assertion);
        let signature = ASAuthorizationPublicKeyCredentialAssertion::signature(&*assertion);
        let user = ASAuthorizationPublicKeyCredentialAssertion::userID(&*assertion);
        let id = b64u(&id.to_vec());
        let user_handle = if user.is_empty() { Value::Null } else { json!(b64u(&user.to_vec())) };
        Ok(json!({"id":id,"rawId":id,"type":"public-key","authenticatorAttachment":"platform","clientExtensionResults":{},"response":{"clientDataJSON":b64u(&client.to_vec()),"authenticatorData":b64u(&auth_data.to_vec()),"signature":b64u(&signature.to_vec()),"userHandle":user_handle}}))
    }

    async fn perform_passkey(app: AppHandle, request_ptr: usize) -> Result<Value, String> {
        // If dispatching to the main thread fails, the closure never runs and the
        // retained request still belongs to us: release it instead of leaking it.
        let release_request = || unsafe { drop(Retained::from_raw(request_ptr as *mut ASAuthorizationRequest)); };
        let (tx, rx) = mpsc::channel();
        let panic_tx = tx.clone();
        app.run_on_main_thread(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
            let Some(mtm) = MainThreadMarker::new() else { let _ = tx.send(Err("authentication must run on the main thread".into())); return; };
            // The request is created before dispatch; transfer its retained pointer
            // explicitly because objc2 correctly marks Objective-C objects !Send.
            let request: Retained<ASAuthorizationRequest> = Retained::from_raw(request_ptr as *mut ASAuthorizationRequest)
                .expect("retained authorization request pointer");
            let requests = NSArray::from_slice(&[&*request]);
            let controller = ASAuthorizationController::initWithAuthorizationRequests(ASAuthorizationController::alloc(), &requests);
            let delegate: Retained<PasskeyDelegate> = msg_send![super(PasskeyDelegate::alloc(mtm).set_ivars(PasskeyIvars { tx: std::sync::Mutex::new(Some(tx)), controller: std::sync::Mutex::new(None) })), init];
            controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            controller.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*delegate)));
            if let Ok(mut slot) = delegate.ivars().controller.lock() { *slot = Some(controller.clone()); }
            let key = &*delegate as *const PasskeyDelegate as usize;
            PASSKEY_DELEGATES.with(|delegates| { delegates.borrow_mut().insert(key, delegate); });
            controller.performRequests();
            }));
            if result.is_err() { let _ = panic_tx.send(Err("passkey error: internal".into())); }
        }).map_err(|e| { release_request(); e.to_string() })?;
        // Bound the delegate-callback wait: without this a sheet dismissed without
        // a callback (or a lost delegate) hangs the command forever. The delegate
        // stays retained until its terminal callback, which then releases it.
        tauri::async_runtime::spawn_blocking(move || match rx.recv_timeout(std::time::Duration::from_secs(300)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("passkey timed out".into()),
            Err(_) => Err("passkey error: internal".into()),
        }).await.map_err(|e| e.to_string())?
    }

    fn registration_request(options: Value) -> Result<usize, String> {
        let rp_id = field(options.get("rp").ok_or("missing rp")?, "id")?.to_string();
        let user = options.get("user").ok_or("missing user")?;
        let user_name = field(user, "name")?.to_string();
        let challenge = decode_b64(field(&options, "challenge")?)?;
        let user_id = decode_b64(field(user, "id")?)?;
        let provider = unsafe { ASAuthorizationPlatformPublicKeyCredentialProvider::initWithRelyingPartyIdentifier(ASAuthorizationPlatformPublicKeyCredentialProvider::alloc(), &NSString::from_str(&rp_id)) };
        let request = unsafe { provider.createCredentialRegistrationRequestWithChallenge_name_userID(&data(&challenge), &NSString::from_str(&user_name), &data(&user_id)) };
        // objc2-authentication-services does not expose the platform request's
        // iOS 17.4 excludedCredentials setter. Omit it; the server rejects duplicates.
        drop(provider);
        let request_ptr = Retained::into_raw(request) as usize;
        Ok(request_ptr)
    }

    pub async fn passkey_register(app: AppHandle, options: Value) -> Result<Value, String> {
        let request_ptr = registration_request(options)?;
        perform_passkey(app, request_ptr).await
    }

    fn assertion_request(options: Value) -> Result<usize, String> {
        let rp_id = field(&options, "rpId")?.to_string();
        let challenge = decode_b64(field(&options, "challenge")?)?;
        let provider = unsafe { ASAuthorizationPlatformPublicKeyCredentialProvider::initWithRelyingPartyIdentifier(ASAuthorizationPlatformPublicKeyCredentialProvider::alloc(), &NSString::from_str(&rp_id)) };
        let request = unsafe { provider.createCredentialAssertionRequestWithChallenge(&data(&challenge)) };
        if let Some(credentials) = options.get("allowCredentials").and_then(Value::as_array).filter(|items| !items.is_empty()) {
            let descriptors: Result<Vec<_>, String> = credentials.iter().map(|item| {
                let bytes = decode_b64(field(item, "id")?)?;
                Ok(unsafe { ASAuthorizationPlatformPublicKeyCredentialDescriptor::initWithCredentialID(ASAuthorizationPlatformPublicKeyCredentialDescriptor::alloc(), &data(&bytes)) })
            }).collect();
            let descriptors = descriptors?;
            let refs: Vec<&ASAuthorizationPlatformPublicKeyCredentialDescriptor> = descriptors.iter().map(|d| &**d).collect();
            let array = NSArray::from_slice(&refs);
            unsafe { request.setAllowedCredentials(&array); }
        }
        drop(provider);
        let request_ptr = Retained::into_raw(request) as usize;
        Ok(request_ptr)
    }

    pub async fn passkey_assert(app: AppHandle, options: Value) -> Result<Value, String> {
        let request_ptr = assertion_request(options)?;
        perform_passkey(app, request_ptr).await
    }

    // ASAuthorizationController's delegate reference is weak. Hold the
    // delegate on the main thread until its terminal callback, then remove it.
    thread_local! {
        static SIGN_IN_DELEGATES: RefCell<HashMap<usize, Retained<SignInDelegate>>> = RefCell::new(HashMap::new());
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "MaqtoSignInDelegate"]
        #[ivars = SignInIvars]
        struct SignInDelegate;

        unsafe impl NSObjectProtocol for SignInDelegate {}

        unsafe impl ASAuthorizationControllerDelegate for SignInDelegate {
            #[unsafe(method(authorizationController:didCompleteWithAuthorization:))]
            fn _did_complete(&self, _controller: &ASAuthorizationController, authorization: &ASAuthorization) {
                let result = unsafe { apple_credential(authorization) };
                finish_sign_in(self.ivars(), result);
                release_sign_in_delegate(self);
            }

            #[unsafe(method(authorizationController:didCompleteWithError:))]
            fn _did_fail(&self, _controller: &ASAuthorizationController, error: &NSError) {
                let result = if error.code() == ASAuthorizationError::Canceled.0 {
                    Err("cancelled".to_string())
                } else {
                    Err(error.localizedDescription().to_string())
                };
                finish_sign_in(self.ivars(), result);
                release_sign_in_delegate(self);
            }
        }

        unsafe impl ASAuthorizationControllerPresentationContextProviding for SignInDelegate {
            #[unsafe(method(presentationAnchorForAuthorizationController:))]
            fn _anchor(&self, _controller: &ASAuthorizationController) -> *mut UIWindow {
                let window = key_window().unwrap_or_else(|| unsafe { UIWindow::new(MainThreadMarker::new_unchecked()) });
                Retained::autorelease_return(window)
            }
        }
    );

    fn finish_sign_in(ivars: &SignInIvars, result: Result<AppleCred, String>) {
        if let Ok(mut slot) = ivars.tx.lock() {
            if let Some(tx) = slot.take() {
                let _ = tx.send(result);
            }
        }
    }

    fn release_sign_in_delegate(delegate: &SignInDelegate) {
        // Keep the receiver alive until this callback method has finished.
        let Some(_keep_alive) = (unsafe {
            Retained::retain(delegate as *const SignInDelegate as *mut SignInDelegate)
        }) else { return };
        if let Ok(mut slot) = delegate.ivars().controller.lock() {
            slot.take();
        }
        let key = delegate as *const SignInDelegate as usize;
        SIGN_IN_DELEGATES.with(|delegates| { delegates.borrow_mut().remove(&key); });
    }

    unsafe fn apple_credential(authorization: &ASAuthorization) -> Result<AppleCred, String> {
        let credential = authorization.credential();
        let Ok(apple) = credential.downcast::<ASAuthorizationAppleIDCredential>() else {
            return Err("unsupported credential".to_string());
        };
        let Some(token) = apple.identityToken() else {
            return Err("missing identity token".to_string());
        };
        let id_token =
            String::from_utf8(token.to_vec()).map_err(|_| "invalid identity token".to_string())?;
        let name = apple.fullName();
        Ok(AppleCred {
            id_token,
            email: apple.email().map(|address| address.to_string()),
            given_name: name.as_ref().and_then(|n| n.givenName()).map(|n| n.to_string()),
            family_name: name.as_ref().and_then(|n| n.familyName()).map(|n| n.to_string()),
        })
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "MaqtoWebAuthAnchor"]
        #[ivars = ()]
        struct WebAuthAnchor;

        unsafe impl NSObjectProtocol for WebAuthAnchor {}

        unsafe impl ASWebAuthenticationPresentationContextProviding for WebAuthAnchor {
            #[unsafe(method(presentationAnchorForWebAuthenticationSession:))]
            fn _anchor(&self, _session: &ASWebAuthenticationSession) -> *mut UIWindow {
                let window = key_window().unwrap_or_else(|| unsafe { UIWindow::new(MainThreadMarker::new_unchecked()) });
                Retained::autorelease_return(window)
            }
        }
    );

    // Native completion blocks own the sender. They remain alive for the full
    // Authentication Services transaction; the async command waits off-main.
    pub async fn apple_sign_in(app: AppHandle, nonce: String) -> Result<AppleCred, String> {
        let (tx, rx) = mpsc::channel();
        let panic_tx = tx.clone();
        app.run_on_main_thread(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(Err("sign-in must run on the main thread".to_string()));
                    return;
                };
                let provider = ASAuthorizationAppleIDProvider::new();
                let request = provider.createRequest();
                request.setNonce(Some(&NSString::from_str(&nonce)));
                let scopes = NSArray::from_slice(&[
                    ASAuthorizationScopeFullName, ASAuthorizationScopeEmail,
                ]);
                request.setRequestedScopes(Some(&scopes));
                let req: &ASAuthorizationRequest = &request;
                let requests = NSArray::from_slice(&[req]);
                let controller = ASAuthorizationController::initWithAuthorizationRequests(
                    ASAuthorizationController::alloc(),
                    &requests,
                );
                let delegate: Retained<SignInDelegate> = msg_send![
                    super(SignInDelegate::alloc(mtm).set_ivars(SignInIvars {
                        tx: std::sync::Mutex::new(Some(tx)),
                        controller: std::sync::Mutex::new(None),
                    })),
                    init
                ];
                controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                controller.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*delegate)));
                if let Ok(mut slot) = delegate.ivars().controller.lock() {
                    *slot = Some(controller.clone());
                }
                let key = &*delegate as *const SignInDelegate as usize;
                SIGN_IN_DELEGATES.with(|delegates| { delegates.borrow_mut().insert(key, delegate); });
                controller.performRequests();
            }));
            // A panic must still answer the waiter, or the command hangs forever.
            if result.is_err() { let _ = panic_tx.send(Err("sign-in failed".into())); }
        }).map_err(|e| e.to_string())?;
        // Bound the wait: the sheet can be dismissed without any delegate callback.
        tauri::async_runtime::spawn_blocking(move || match rx.recv_timeout(std::time::Duration::from_secs(300)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("sign-in timed out".into()),
            Err(_) => Err("sign-in failed".into()),
        })
            .await.map_err(|e| e.to_string())?
    }

    pub async fn web_auth(app: AppHandle, url: String, scheme: String) -> Result<String, String> {
        // The app only ever handles its own callback scheme ('maqto', the page
        // passes it and the deep-link config declares it). Anything else would
        // hand the auth result to another app.
        if scheme != "maqto" { return Err("unsupported callback scheme".into()); }
        // Never open the auth session on plain http (or a non-URL string): the
        // page would hand tokens to the network.
        if !url.trim_start().to_lowercase().starts_with("https://") {
            return Err("authentication URL must use https".into());
        }
        let (tx, rx) = mpsc::channel();
        app.run_on_main_thread(move || unsafe {
            let parsed = NSURL::URLWithString(&NSString::from_str(&url));
            let Some(parsed) = parsed else { let _ = tx.send(Err("invalid URL".into())); return; };
            let scheme = NSString::from_str(&scheme);
            let Some(mtm) = MainThreadMarker::new() else {
                let _ = tx.send(Err("authentication must run on the main thread".to_string()));
                return;
            };
            let anchor: Retained<WebAuthAnchor> =
                msg_send![super(WebAuthAnchor::alloc(mtm).set_ivars(())), init];
            // Shared with the completion block below so the session and its
            // anchor live until Authentication Services calls it exactly once.
            let alive: std::rc::Rc<
                std::cell::Cell<
                    Option<(Retained<ASWebAuthenticationSession>, Retained<WebAuthAnchor>)>,
                >,
            > = Default::default();
            let alive_in_block = alive.clone();
            let callback_tx = tx.clone();
            let callback = RcBlock::new(move |callback_url: *mut NSURL, error: *mut NSError| {
                // Break the session -> block -> session retain cycle now that
                // the transaction is done; both deallocate with this block.
                let _keep_alive = alive_in_block.take();
                if let Some(callback_url) = callback_url.as_ref() {
                    match callback_url.absoluteString() {
                        Some(s) => { let _ = callback_tx.send(Ok(s.to_string())); }
                        None => { let _ = callback_tx.send(Err("authentication failed".into())); }
                    }
                } else if let Some(error) = error.as_ref() {
                    let _ = callback_tx.send(Err(if error.code() == 1 { "cancelled".into() } else { error.localizedDescription().to_string() }));
                } else { let _ = callback_tx.send(Err("authentication failed".into())); }
            });
            #[allow(deprecated)]
            let session = ASWebAuthenticationSession::initWithURL_callbackURLScheme_completionHandler(
                ASWebAuthenticationSession::alloc(), &parsed, Some(&scheme), RcBlock::as_ptr(&callback),
            );
            session.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*anchor)));
            session.setPrefersEphemeralWebBrowserSession(false);
            alive.set(Some((session.clone(), anchor)));
            if !session.start() {
                alive.take();
                let _ = tx.send(Err("authentication session could not start".into()));
            }
        }).map_err(|e| e.to_string())?;
        // Bound the wait like apple sign-in: a session dismissed without its
        // completion block firing must not hang the command forever.
        tauri::async_runtime::spawn_blocking(move || match rx.recv_timeout(std::time::Duration::from_secs(300)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("authentication timed out".into()),
            Err(_) => Err("authentication failed".into()),
        })
            .await.map_err(|e| e.to_string())?
    }
}

#[cfg(target_os = "ios")]
fn configure_ios_page_scroll(inner: *mut std::ffi::c_void) {
    use objc2::{msg_send, runtime::AnyObject};
    unsafe {
        let wk = inner as *mut AnyObject;
        let scroll: *mut AnyObject = msg_send![wk, scrollView];
        let _: () = msg_send![scroll, setMinimumZoomScale: 1.0_f64];
        let _: () = msg_send![scroll, setMaximumZoomScale: 1.0_f64];
        let _: () = msg_send![scroll, setZoomScale: 1.0_f64];
        let _: () = msg_send![scroll, setBouncesZoom: false];
        let _: () = msg_send![scroll, setBounces: false];
        let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2_isize];
    }
}

fn exe_name(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

// Sidecars sit next to the app executable (bundle and dev target dir).
fn sidecar(name: &str) -> PathBuf {
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default();
    dir.join(exe_name(name))
}

#[tauri::command]
fn build_flavor() -> &'static str {
    // Windows Store copy = built without the updater (no default features).
    if cfg!(feature = "mas") { "mas" } else if cfg!(feature = "dmg") { "dmg" } else { "store" }
}

fn command(bin: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn background_command(bin: &Path) -> Command {
    #[cfg(unix)]
    if Path::new("/usr/bin/nice").is_file() {
        let mut cmd = command(Path::new("/usr/bin/nice"));
        cmd.args(["-n", "10"]).arg(bin);
        return cmd;
    }
    #[allow(unused_mut)]
    let mut cmd = command(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_4000); // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    }
    cmd
}

fn tail(s: &str) -> String {
    let lines: Vec<&str> = s.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(4)..].join("\n")
}

/// Run a long job and retain its stderr tail for callers. Killable through `cancel`.
fn run_job(state: &AppState, bin: &Path, args: &[String], on_line: impl Fn(&str) + Send + Sync + 'static) -> R<String> {
    let _job = state.job_lock.try_lock().map_err(|_| "another job is running")?;
    let mut child = command(bin).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("{}: {e}", bin.display()))?;
    let Some(out) = child.stdout.take() else { let _=child.kill(); return Err("missing child stdout".into()) };
    let Some(errp) = child.stderr.take() else { let _=child.kill(); return Err("missing child stderr".into()) };
    match state.job.lock() { Ok(mut slot)=>*slot=Some(child), Err(e)=>{ let mut child=child; let _=child.kill(); return Err(err(e)); } }
    let on_line = Arc::new(on_line);
    let f2 = on_line.clone();
    let err_buf = Arc::new(Mutex::new(String::new()));
    let eb = err_buf.clone();
    let t_err = std::thread::spawn(move || {
        let mut r = BufReader::new(errp);
        let mut buf = Vec::new();
        // whisper prints progress with \r, so split on both
        let mut byte = [0u8; 1];
        while r.read(&mut byte).map(|n| n > 0).unwrap_or(false) {
            if byte[0] == b'\n' || byte[0] == b'\r' {
                let l = String::from_utf8_lossy(&buf).to_string();
                f2(&l);
                let mut e = eb.lock().unwrap();
                e.push_str(&l);
                e.push('\n');
                if e.len() > 8000 { let cut = e.len() - 8000; let cut = (cut..e.len()).find(|i| e.is_char_boundary(*i)).unwrap_or(0); e.drain(..cut); }
                buf.clear();
            } else {
                buf.push(byte[0]);
            }
        }
    });
    for l in BufReader::new(out).lines().map_while(Result::ok) {
        on_line(&l);
    }
    t_err.join().ok();
    let status = state.job.lock().map_err(err)?.take().map(|mut c| c.wait());
    match status {
        Some(Ok(s)) if s.success() => Ok(std::mem::take(&mut *err_buf.lock().map_err(err)?)),
        Some(Ok(_)) => Err(tail(&err_buf.lock().map_err(err)?)),
        Some(Err(e)) => Err(err(e)),
        None => Err("cancelled".into()),
    }
}

// iPhone captions: stops the speech model download and the whisper run.
#[cfg(target_os = "ios")]
static ASR_STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn cancel(state: State<AppState>) {
    #[cfg(target_os = "ios")]
    ASR_STOP.store(true, std::sync::atomic::Ordering::Relaxed);
    stems::STOP.store(true, std::sync::atomic::Ordering::Relaxed);
    #[cfg(all(target_os = "macos", feature = "mas"))]
    state.whisper_cancel.store(true, std::sync::atomic::Ordering::Relaxed);
    if let Ok(mut slot) = state.job.lock() { if let Some(mut c) = slot.take() {
        let _ = c.kill();
    }}
    if let Ok(mut jobs) = PX_JOBS.lock() { for (_, slot) in jobs.drain() { if let Ok(mut slot) = slot.lock() { if let Some(mut c) = slot.take() { let _ = c.kill(); } } } }
    if let Ok(mut active) = state.media_proxy.lock() { if let Some(job) = active.as_mut() { job.cancelled = true; if let Some(child) = job.child.as_mut() { let _ = child.kill(); } } }
}

fn probe_one(p: &str) -> R<Value> {
    let source_key = media_source_key(p).ok();
    let out = command(&sidecar("ffprobe"))
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", p])
        .output().map_err(err)?;
    if !out.status.success() { return Err(tail(&String::from_utf8_lossy(&out.stderr))); }
    let j: Value = serde_json::from_slice(&out.stdout).map_err(err)?;
    let streams = j["streams"].as_array().cloned().unwrap_or_default();
    let v = streams.iter().find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    let a = streams.iter().find(|s| s["codec_type"] == "audio");
    if v.is_none() && a.is_none() { return Err("unsupported file".into()); }
    let ext = Path::new(p).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let is_img = IMAGE_EXT.contains(&ext.as_str());
    let (mut w, mut h) = v.map(|v| (v["width"].as_u64().unwrap_or(0), v["height"].as_u64().unwrap_or(0))).unwrap_or((0, 0));
    let rot = v.and_then(|v| {
        v["side_data_list"].as_array().and_then(|l| l.iter().find_map(|d| d["rotation"].as_f64()))
            .or_else(|| v["tags"]["rotate"].as_str().and_then(|s| s.parse().ok()))
    }).unwrap_or(0.0).abs() as i64;
    if rot == 90 || rot == 270 { std::mem::swap(&mut w, &mut h); }
    let num = |x: &Value| x.as_str().and_then(|s| s.parse::<f64>().ok());
    let dur = num(&j["format"]["duration"]).or_else(|| v.and_then(|v| num(&v["duration"]))).or_else(|| a.and_then(|a| num(&a["duration"]))).unwrap_or(0.0);
    let fps = v.and_then(|v| v["avg_frame_rate"].as_str().or(v["r_frame_rate"].as_str())).and_then(|s| s.split_once('/'))
        .and_then(|(a, b)| Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok().filter(|b| *b > 0.0)?)).unwrap_or(0.0);
    let kind = if is_img { "image" } else if v.is_some() { "video" } else { "audio" };
    let name = Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut media = json!({ "path": p, "name": name, "kind": kind, "dur": if is_img { Value::Null } else { json!(dur) },
        "w": w, "h": h, "fps": fps, "hasAudio": a.is_some() && !is_img, "audioChannels": a.and_then(|a| a["channels"].as_u64()) });
    media["firstMarker"] = json!(j["chapters"].as_array().into_iter().flatten()
        .filter_map(|c| num(&c["start_time"])).filter(|t| t.is_finite() && *t >= 0.0)
        .min_by(f64::total_cmp));
    media["size"] = json!(std::fs::metadata(p).map(|m| m.len()).ok());
    if v.is_some() { media["sourceKey"] = json!(source_key); }
    if let Some(v) = v.filter(|_| !is_img) {
        let hdr = v["color_transfer"] == "arib-std-b67" || v["color_transfer"] == "smpte2084" || v["color_primaries"] == "bt2020";
        media["hdr"] = json!(hdr);
        media["codec"] = v["codec_name"].clone();
        let bitrate = num(&v["bit_rate"]).filter(|b| *b > 0.0).or_else(|| num(&j["format"]["bit_rate"]));
        media["bitrate"] = json!(bitrate);
        if hdr {
            for (key, stream_key) in [("trc", "color_transfer"), ("primaries", "color_primaries"), ("matrix", "color_space")] {
                let value = v[stream_key].as_str().filter(|s| !matches!(*s, "unknown" | "unspecified"));
                media[key] = json!(value);
            }
        }
    }
    Ok(media)
}

#[tauri::command]
fn media_base(srv: State<Arc<MediaServer>>) -> String {
    srv.base.clone()
}

#[tauri::command]
async fn probe(srv: State<'_, Arc<MediaServer>>, paths: Vec<String>) -> Result<Value, ()> {
    let srv = srv.inner().clone();
    Ok(tauri::async_runtime::spawn_blocking(move || {
        let (mut ok, mut bad) = (vec![], vec![]);
        for p in paths {
            match probe_one(&p) {
                Ok(v) => { srv.allow(&p); ok.push(v) }
                Err(e) => bad.push(format!("{}: {e}", Path::new(&p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(p.clone()))),
            }
        }
        json!({ "ok": ok, "bad": bad })
    }).await.unwrap_or(json!({ "ok": [], "bad": [] })))
}

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = path.with_file_name(format!("{name}.{}.tmp", std::process::id()));
    let r = (|| { let mut f = std::fs::File::create(&tmp)?; f.write_all(data)?; f.sync_all()?; std::fs::rename(&tmp, path) })();
    // App Store sandbox grants only the picked file, not its folder: fall back to an in-place write
    if r.is_err() { let _ = std::fs::remove_file(&tmp); return std::fs::write(path, data); }
    r
}

#[tauri::command]
fn save_project(path: String, json: String) -> R<()> {
    if !(path.ends_with(".maqto") || path.ends_with(".kadr")) { return Err("project files end with .maqto".into()); }
    write_atomic(Path::new(&path), json.as_bytes()).map_err(err)
}

#[tauri::command]
fn save_chapters(path: String, text: String) -> R<()> {
    if !path.to_ascii_lowercase().ends_with(".txt") { return Err("chapter files end with .txt".into()); }
    std::fs::write(path, text).map_err(err)
}

#[tauri::command]
fn save_timeline(path: String, text: String) -> R<()> {
    if !["fcpxml", "edl", "otio"].iter().any(|ext| timeline_extension(&path, ext)) {
        return Err("timeline files end with .fcpxml, .edl or .otio".into());
    }
    std::fs::write(path, text).map_err(err)
}

#[tauri::command]
fn save_srt(path: String, text: String) -> R<()> {
    if !timeline_extension(&path, "srt") { return Err("Subtitle files end with .srt".into()); }
    std::fs::write(path, text).map_err(err)
}

#[tauri::command]
fn save_png(path: String, bytes: Vec<u8>) -> R<()> {
    if !timeline_extension(&path, "png") { return Err("Frame files end with .png".into()); }
    std::fs::write(path, bytes).map_err(err)
}

fn timeline_extension(path: &str, ext: &str) -> bool {
    Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

#[tauri::command]
fn read_timeline(path: String) -> R<String> {
    if !["fcpxml", "otio"].iter().any(|ext| timeline_extension(&path, ext)) {
        return Err("timeline files end with .fcpxml or .otio".into());
    }
    std::fs::read_to_string(path).map_err(err)
}

#[tauri::command]
async fn open_project(srv: State<'_, Arc<MediaServer>>, path: String) -> R<Value> {
    if !(path.ends_with(".maqto") || path.ends_with(".kadr")) { return Err("project files end with .maqto".into()); }
    let srv = srv.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut p: Value = serde_json::from_str(&std::fs::read_to_string(&path).map_err(err)?).map_err(err)?;
        let mut missing = vec![];
        let mut missing_ids = vec![];
        // Collected projects store paths relative to the .maqto; resolve them (absolute paths are untouched).
        let dir = Path::new(&path).parent().unwrap_or(Path::new("")).to_path_buf();
        if let Some(items) = p["items"].as_array_mut() {
            for it in items {
                if let Some(f) = it["color"]["lut"]["file"].as_str().map(|f| collect::resolve_rel(&dir, f)) { it["color"]["lut"]["file"] = json!(f); }
            }
        }
        if let Some(m) = p["media"].as_object_mut() {
            for (id, v) in m.iter_mut() {
                let Some(f) = v["path"].as_str() else { continue };
                if f.is_empty() { continue; } // fill layers have no file
                let f = collect::resolve_rel(&dir, f);
                v["path"] = json!(f);
                let f = f.as_str();
                if Path::new(f).exists() {
                    if v["size"].is_null() { if let Ok(md) = std::fs::metadata(f) { v["size"] = json!(md.len()); } }
                    srv.allow(f);
                    if v["kind"] == "image" {
                        v["sourceKey"] = json!(media_source_key(f).ok());
                    } else if v["kind"] == "video" && (!v["hdr"].is_boolean()
                        || v["sourceKey"].as_str() != media_source_key(f).ok().as_deref())
                    {
                        if let Ok(probed) = probe_one(f) {
                            // Old projects only gain the newer source keys; a saved size/length/rate is never overwritten.
                            for key in ["w", "h", "dur", "fps", "hasAudio", "audioChannels", "hdr", "trc", "primaries", "matrix", "codec", "bitrate", "sourceKey", "firstMarker"] {
                                if matches!(key, "w" | "h" | "dur" | "fps") && !v[key].is_null() { continue; }
                                v[key] = probed[key].clone();
                            }
                        }
                    }
                } else { missing.push(v["name"].clone()); missing_ids.push(json!(id)); }
            }
        }
        Ok(json!({ "project": p, "missing": missing, "missingIds": missing_ids }))
    }).await.map_err(err)?
}

#[tauri::command]
fn work_begin(state: State<AppState>) -> R<Value> {
    let mut n = state.next.lock().unwrap();
    *n += 1;
    let dir = std::env::temp_dir().join(format!("maqto-{}-{}", std::process::id(), *n));
    std::fs::create_dir_all(&dir).map_err(err)?;
    state.dirs.lock().unwrap().insert(*n, dir.clone());
    Ok(json!({ "id": *n, "path": dir.to_string_lossy().replace('\\', "/") }))
}

fn work_dir(state: &AppState, id: u32) -> R<PathBuf> {
    state.dirs.lock().unwrap().get(&id).cloned().ok_or_else(|| "bad work dir".to_string())
}

#[tauri::command]
fn work_end(state: State<AppState>, id: u32) {
    if let Some(d) = state.dirs.lock().unwrap().remove(&id) { let _ = std::fs::remove_dir_all(d); }
}

#[tauri::command(async)]
fn write_work(state: State<AppState>, request: tauri::ipc::Request) -> R<String> {
    // Export side files (baked colour LUTs, mask images) into a job's work dir.
    let h = request.headers();
    let id: u32 = h.get("x-id").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).ok_or("x-id")?;
    let name = h.get("x-name").and_then(|v| v.to_str().ok()).ok_or("x-name")?;
    let (stem, ext) = name.rsplit_once('.').ok_or("bad name")?;
    let ok = !stem.is_empty() && stem.len() <= 40 && stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && matches!(ext, "cube" | "png" | "ffconcat" | "ffmetadata");
    if !ok { return Err("bad file name".into()); }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw body".into()) };
    let p = work_dir(&state, id)?.join(name);
    std::fs::write(&p, bytes).map_err(err)?;
    Ok(p.to_string_lossy().replace('\\', "/"))
}

/// LUT library: .cube files shipped in the app (resources/luts) and ones the user imported (app data/luts).
#[tauri::command]
fn lut_library(app: AppHandle, srv: State<Arc<MediaServer>>) -> R<Value> {
    let mut out = vec![];
    let dirs = [(app.path().resource_dir().map_err(err)?.join("luts"), true), (app.path().app_data_dir().map_err(err)?.join("luts"), false)];
    for (dir, builtin) in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().map_or(false, |x| x.eq_ignore_ascii_case("cube"))).collect();
        files.sort();
        for f in files {
            let s = f.to_string_lossy().into_owned();
            srv.allow(&s);
            out.push(json!({ "name": f.file_stem().map(|x| x.to_string_lossy().into_owned()), "path": s, "builtin": builtin }));
        }
    }
    Ok(json!(out))
}

/// Copy an imported .cube into the user's library so it stays listed.
#[tauri::command]
fn lut_add(app: AppHandle, path: String) -> R<String> {
    let src = Path::new(&path);
    if !src.extension().map_or(false, |x| x.eq_ignore_ascii_case("cube")) { return Err("only .cube files".into()); }
    let dir = app.path().app_data_dir().map_err(err)?.join("luts");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let dst = dir.join(src.file_name().ok_or("bad name")?);
    if dst != src { std::fs::copy(src, &dst).map_err(err)?; }
    Ok(dst.to_string_lossy().into_owned())
}

const AUDIO_EXT: [&str; 8] = ["wav", "mp3", "m4a", "aac", "ogg", "flac", "aif", "aiff"];
fn is_audio(p: &Path) -> bool { p.extension().map_or(false, |x| AUDIO_EXT.iter().any(|e| x.eq_ignore_ascii_case(e))) }
fn walk_audio(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) { walk(dir, depth, is_audio, out) }
fn walk(dir: &Path, depth: u8, ok: fn(&Path) -> bool, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() { if depth > 0 { walk(&p, depth - 1, ok, out); } } else if ok(&p) { out.push(p); }
    }
}
fn is_video(p: &Path) -> bool { p.extension().map_or(false, |x| ["mp4", "mov", "webm", "m4v"].iter().any(|e| x.eq_ignore_ascii_case(e))) }

/// Overlay clips (dust, light leaks…): app data/overlays/<category>/<file>, laid over the video in screen mode.
#[tauri::command]
fn overlay_library(app: AppHandle, srv: State<Arc<MediaServer>>) -> R<Value> {
    let root = app.path().app_data_dir().map_err(err)?.join("overlays");
    let mut files = vec![];
    walk(&root, 1, is_video, &mut files);
    files.sort();
    Ok(json!(files.iter().map(|f| {
        let s = f.to_string_lossy().into_owned();
        srv.allow(&s);
        json!({ "name": f.file_stem().map(|x| x.to_string_lossy().into_owned()), "path": s })
    }).collect::<Vec<_>>()))
}

/// Sound effects library: app data/sfx/<category>/<file>.
#[tauri::command]
fn sfx_library(app: AppHandle, srv: State<Arc<MediaServer>>) -> R<Value> {
    let root = app.path().app_data_dir().map_err(err)?.join("sfx");
    let mut files = vec![];
    walk_audio(&root, 1, &mut files);
    files.sort();
    Ok(json!(files.iter().map(|f| {
        let s = f.to_string_lossy().into_owned();
        srv.allow(&s);
        let cat = f.parent().filter(|d| *d != root).and_then(|d| d.file_name()).map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
        json!({ "cat": cat, "name": f.file_stem().map(|x| x.to_string_lossy().into_owned()), "path": s })
    }).collect::<Vec<_>>()))
}

/// Copy every sound under a folder into the library; each file's own folder becomes its category.
#[tauri::command(async)]
fn sfx_import(app: AppHandle, dir: String) -> R<usize> {
    let src = Path::new(&dir);
    let root = app.path().app_data_dir().map_err(err)?.join("sfx");
    let mut files = vec![];
    walk_audio(src, 6, &mut files);
    for f in &files {
        let cat = f.parent().and_then(|d| d.file_name()).map(|x| x.to_string_lossy().into_owned()).unwrap_or_else(|| "Sounds".into());
        let d = root.join(cat);
        std::fs::create_dir_all(&d).map_err(err)?;
        std::fs::copy(f, d.join(f.file_name().ok_or("bad name")?)).map_err(err)?;
    }
    Ok(files.len())
}

/// Remove a LUT the user imported (never one shipped with the app).
#[tauri::command]
fn lut_remove(app: AppHandle, path: String) -> R<()> {
    let dir = app.path().app_data_dir().map_err(err)?.join("luts");
    let p = Path::new(&path);
    if p.parent() != Some(dir.as_path()) { return Err("not an imported LUT".into()); }
    std::fs::remove_file(p).map_err(err)
}

/// A user's .cube colour LUT, read as text (size-capped).
#[tauri::command]
fn read_lut(path: String) -> R<String> {
    if !path.to_lowercase().ends_with(".cube") { return Err("only .cube files".into()); }
    if std::fs::metadata(&path).map_err(err)?.len() > 32 << 20 { return Err("LUT file too big".into()); }
    std::fs::read_to_string(&path).map_err(err)
}

// Raw body: PNG bytes. Headers: x-id (work dir), x-name (fNNNNN.png).
#[tauri::command(async)]
fn write_frame(state: State<AppState>, request: tauri::ipc::Request) -> R<()> {
    let h = request.headers();
    let id: u32 = h.get("x-id").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).ok_or("x-id")?;
    let name = h.get("x-name").and_then(|v| v.to_str().ok()).ok_or("x-name")?;
    let ok = name.len() <= 24 && name.strip_suffix(".png").map_or(false, |st| !st.is_empty() && st.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    if !ok { return Err("bad frame name".into()); }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw body".into()) };
    std::fs::write(work_dir(&state, id)?.join(name), bytes).map_err(err)
}

// Raw body: recorded audio. Header x-ext: m4a | webm. Saved under app data/recordings.
#[tauri::command(async)]
fn save_recording(app: AppHandle, request: tauri::ipc::Request) -> R<String> {
    let ext = request.headers().get("x-ext").and_then(|v| v.to_str().ok()).unwrap_or("m4a");
    let ext = match ext { "webm" => "webm", "png" => "png", _ => "m4a" };
    let kind = if ext == "png" { "freeze" } else { "voiceover" };
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw body".into()) };
    let dir = app.path().app_data_dir().map_err(err)?.join("recordings");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_millis()).unwrap_or(0);
    let file = dir.join(format!("{kind}-{secs}{nanos:03}.{ext}"));
    std::fs::write(&file, bytes).map_err(err)?;
    Ok(file.to_string_lossy().to_string())
}

#[tauri::command]
async fn export_run(app: AppHandle, id: u32, args: Vec<String>, concat: Option<String>, duration: f64) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let dir = work_dir(&state, id)?;
        if let Some(c) = concat { std::fs::write(dir.join("text.ffconcat"), c).map_err(err)?; }
        let a = app.clone();
        let r = assert_original_inputs(&app, &args).and_then(|()| run_job(&state, &sidecar("ffmpeg"), &args, move |l| {
            if let Some(us) = l.strip_prefix("out_time_us=").and_then(|s| s.trim().parse::<f64>().ok()) {
                let _ = a.emit("progress", json!({ "label": "export", "p": (us / 1e6 / duration).clamp(0.0, 1.0) }));
            }
        }));
        if let Some(d) = state.dirs.lock().unwrap().remove(&id) { let _ = std::fs::remove_dir_all(d); }
        r.map(|_| ())
    }).await.map_err(err)?
}

#[tauri::command]
async fn loudness_measure(app: AppHandle, args: Vec<String>) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        assert_original_inputs(&app, &args)?;
        let log = run_job(&app.state::<AppState>(), &sidecar("ffmpeg"), &args, |_| {})?;
        let end = log.rfind("\n}").ok_or("missing loudness analysis")? + 1;
        let start = log[..end].rfind("\n{").ok_or("missing loudness analysis")? + 1;
        serde_json::from_str(&log[start..=end]).map_err(err)
    }).await.map_err(err)?
}

fn model_path(app: &AppHandle, model: &str) -> R<PathBuf> {
    if !MODELS.contains(&model) { return Err(format!("unknown model {model}")); }
    Ok(app.path().app_data_dir().map_err(err)?.join("models").join(format!("ggml-{model}.bin")))
}

/// Preview proxy for a speed-curve clip: the export's own retime graph rendered once at a small size,
/// cached by its arguments, so the preview plays it at normal speed instead of changing the rate
/// every frame. The output path in `args` is the "__OUT__" placeholder.
// Running proxy renders by job id (a clip id), so a newer edit of the same clip can stop the old one.
// A project file the OS asked us to open (double-click / "Open with"): kept until the page takes it.
static OPEN_FILE: Mutex<Option<String>> = Mutex::new(None);
fn offer_file(app: &AppHandle, p: PathBuf) {
    if !matches!(p.extension().and_then(|e| e.to_str()), Some("maqto" | "kadr")) { return; }
    *OPEN_FILE.lock().unwrap() = Some(p.to_string_lossy().into_owned());
    let _ = app.emit("open-file", ());
}
#[tauri::command]
fn take_open_file() -> Option<String> { OPEN_FILE.lock().unwrap().take() }
static PX_JOBS: std::sync::LazyLock<Mutex<HashMap<String, Arc<Mutex<Option<Child>>>>>> = std::sync::LazyLock::new(Default::default);

#[tauri::command]
async fn proxy_render(app: AppHandle, srv: State<'_, Arc<MediaServer>>, args: Vec<String>, job: Option<String>, total: Option<f64>) -> R<String> {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    args.hash(&mut h);
    let dir = app.path().app_data_dir().map_err(err)?.join("proxy");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let out = dir.join(format!("{:016x}.mp4", h.finish()));
    if !out.exists() {
        let o = out.clone();
        let a2 = app.clone();
        tauri::async_runtime::spawn_blocking(move || -> R<()> {
            let tmp = o.with_extension("part.mp4");
            let t = tmp.to_string_lossy().into_owned();
            let mut a: Vec<String> = args.into_iter().map(|x| if x == "__OUT__" { t.clone() } else { x }).collect();
            a.splice(0..0, ["-progress".to_string(), "pipe:1".to_string(), "-nostats".to_string()]);
            let mut child = command(&sidecar("ffmpeg")).args(&a).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
            let Some(so) = child.stdout.take() else { let _=child.kill(); return Err("missing child stdout".into()) };
            let Some(mut se) = child.stderr.take() else { let _=child.kill(); return Err("missing child stderr".into()) };
            let slot = Arc::new(Mutex::new(Some(child)));
            if let Some(j) = &job {
                if let Some(old) = PX_JOBS.lock().map_err(err)?.insert(j.clone(), slot.clone()) {
                    if let Some(mut c) = old.lock().map_err(err)?.take() { let _ = c.kill(); }
                }
            }
            let errs = std::thread::spawn(move || { let mut s = String::new(); let _ = se.read_to_string(&mut s); s });
            let tot = total.unwrap_or(0.0);
            for l in BufReader::new(so).lines().map_while(Result::ok) {
                if let (Some(j), Some(us)) = (&job, l.strip_prefix("out_time_us=").and_then(|s| s.trim().parse::<f64>().ok())) {
                    if tot > 0.0 { let _ = a2.emit("pxprog", json!({ "job": j, "p": (us / 1e6 / tot).clamp(0.0, 0.99) })); }
                }
            }
            let child = slot.lock().map_err(err)?.take();
            if let Some(j) = &job {
                let mut jobs = PX_JOBS.lock().map_err(err)?;
                if jobs.get(j).is_some_and(|s| Arc::ptr_eq(s, &slot)) { jobs.remove(j); }
            }
            let Some(mut child) = child else { let _ = std::fs::remove_file(&tmp); return Err("cancelled".into()) };
            let st = child.wait().map_err(|e| { let _ = std::fs::remove_file(&tmp); err(e) })?;
            let e = errs.join().unwrap_or_default();
            if !st.success() { let _ = std::fs::remove_file(&tmp); return Err(tail(&e)); }
            std::fs::rename(&tmp, &o).map_err(|e| { let _ = std::fs::remove_file(&tmp); err(e) })
        }).await.map_err(err)??;
    }
    let s = out.to_string_lossy().into_owned();
    srv.allow(&s);
    Ok(s)
}

/// Stop the proxy render running for a clip (its curve changed again).
#[tauri::command]
fn proxy_cancel(job: String) {
    if let Ok(mut jobs) = PX_JOBS.lock() { if let Some(s) = jobs.remove(&job) { if let Ok(mut slot) = s.lock() { if let Some(mut c) = slot.take() { let _ = c.kill(); } } } }
}

struct MediaProxyJob {
    id: String,
    path: String,
    cancelled: bool,
    child: Option<Child>,
}

fn proxy_hash(value: impl std::hash::Hash) -> String {
    use std::hash::Hasher;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut h);
    format!("{:016x}", h.finish())
}

fn media_source_key(path: &str) -> R<String> {
    let meta = std::fs::metadata(path).map_err(err)?;
    Ok(proxy_hash((path, meta.len(), meta.modified().map_err(err)?)))
}

fn media_proxy_dir(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_cache_dir().map_err(err)?.join("media-proxies"))
}

fn media_proxy_path(dir: &Path, path: &str, source_key: &str, high: bool) -> PathBuf {
    dir.join(format!("{}-{source_key}-{}.mp4", proxy_hash(path), if high { 1280 } else { 960 }))
}

fn assert_original_inputs(app: &AppHandle, args: &[String]) -> R<()> {
    let dir = media_proxy_dir(app)?;
    let canonical = dir.canonicalize().ok();
    for pair in args.windows(2).filter(|pair| pair[0] == "-i") {
        let path = Path::new(&pair[1]);
        if path.starts_with(&dir) || canonical.as_ref().is_some_and(|d| path.canonicalize().is_ok_and(|p| p.starts_with(d))) {
            return Err("Editing proxies cannot be used as export inputs".into());
        }
    }
    Ok(())
}

#[tauri::command]
async fn media_proxy_info(app: AppHandle, srv: State<'_, Arc<MediaServer>>, paths: Vec<String>, high: bool) -> R<Value> {
    let dir = media_proxy_dir(&app)?;
    let srv = srv.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut entries = serde_json::Map::new();
        for path in paths {
            let Ok(key) = media_source_key(&path) else { continue };
            let out = media_proxy_path(&dir, &path, &key, high);
            let cached = out.is_file().then(|| {
                let out = out.to_string_lossy().into_owned();
                srv.allow(&out);
                out
            });
            entries.insert(path, json!({ "sourceKey": key, "path": cached }));
        }
        Value::Object(entries)
    }).await.map_err(err)
}

#[tauri::command]
fn media_proxy_size(app: AppHandle) -> R<u64> {
    Ok(std::fs::read_dir(media_proxy_dir(&app)?).into_iter().flatten().flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "mp4"))
        .filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
}

#[tauri::command(async)]
fn delete_media_proxies(app: AppHandle, state: State<AppState>, path: Option<String>) -> R<()> {
    let active = state.media_proxy.lock().unwrap();
    if active.as_ref().is_some_and(|job| path.as_ref().is_none_or(|p| *p == job.path)) {
        return Err("Cancel the media proxy job before deleting it".into());
    }
    let prefix = path.map(|p| format!("{}-", proxy_hash(p)));
    let entries = match std::fs::read_dir(media_proxy_dir(&app)?) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(err(e)),
    };
    for e in entries {
        let e = e.map_err(err)?;
        let name = e.file_name();
        let name = name.to_string_lossy();
        if (name.ends_with(".mp4") || name.ends_with(".part"))
            && prefix.as_ref().is_none_or(|p| name.starts_with(p))
        {
            std::fs::remove_file(e.path()).map_err(err)?;
        }
    }
    Ok(())
}

fn encode_media_proxy(app: &AppHandle, job: &Mutex<Option<MediaProxyJob>>, args: &[String], duration: f64, id: &str) -> R<()> {
    let mut active = job.lock().map_err(err)?;
    let active_job = active.as_mut().ok_or("cancelled")?;
    if active_job.cancelled { return Err("cancelled".into()); }
    let mut child = command(&sidecar("ffmpeg")).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
    let Some(stdout) = child.stdout.take() else { let _=child.kill(); return Err("missing child stdout".into()) };
    let Some(mut stderr) = child.stderr.take() else { let _=child.kill(); return Err("missing child stderr".into()) };
    active_job.child = Some(child);
    drop(active);
    let stderr = std::thread::spawn(move || {
        let mut log = String::new();
        let _ = stderr.read_to_string(&mut log);
        log
    });
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|s| s.parse::<f64>().ok()) {
            if duration > 0.0 {
                let _ = app.emit("mediaproxyprog", json!({ "job": id, "p": (us / 1e6 / duration).clamp(0.0, 0.99) }));
            }
        }
    }
    let log = stderr.join().unwrap_or_default();
    let mut active = job.lock().map_err(err)?;
    let active_job = active.as_mut().ok_or("cancelled")?;
    let status = active_job.child.take().ok_or("cancelled")?.wait().map_err(err)?;
    if active_job.cancelled { return Err("cancelled".into()); }
    if status.success() { Ok(()) } else { Err(tail(&log)) }
}

/// `G.toneMap` (graph.js) produces only the empty string or one fixed filter chain:
/// optional `:tin`/`:pin`/`:min` input tags (in that order) and one of two curves.
fn tone_map_ok(s: &str) -> bool {
    if s.is_empty() { return true; }
    let Some(mut rest) = s.strip_prefix("zscale=t=linear:npl=100") else { return false };
    for tag in [":tin=bt2020-10", ":pin=bt2020", ":min=bt2020nc"] {
        if let Some(r) = rest.strip_prefix(tag) { rest = r; }
    }
    matches!(rest,
        ",format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:peak=1:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
        | ",format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p")
}

#[tauri::command]
async fn make_proxy(app: AppHandle, srv: State<'_, Arc<MediaServer>>, path: String, high: bool, tone_map: String, job: String, source_key: String) -> R<String> {
    if !tone_map_ok(&tone_map) { return Err("Invalid tone map".into()); }
    let srv = srv.inner().clone();
    let dir = media_proxy_dir(&app)?;
    let out = media_proxy_path(&dir, &path, &source_key, high);
    {
        let state = app.state::<AppState>();
        let mut active = state.media_proxy.lock().map_err(err)?;
        if active.is_some() { return Err("another media proxy is running".into()); }
        *active = Some(MediaProxyJob { id: job.clone(), path: path.clone(), cancelled: false, child: None });
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let tmp = out.with_extension("part");
        let cached = out.is_file();
        let result = (|| {
            if media_source_key(&path)? != source_key { return Err("Source changed".into()); }
            if !cached {
                std::fs::create_dir_all(&dir).map_err(err)?;
                let m = probe_one(&path)?;
                if m["kind"] != "video" { return Err("Expected video".into()); }
                let w = m["w"].as_f64().filter(|w| *w > 0.0).ok_or("Missing video width")?;
                let h = m["h"].as_f64().filter(|h| *h > 0.0).ok_or("Missing video height")?;
                let scale = (if high { 1280.0 } else { 960.0 } / w.max(h)).min(1.0);
                let even = |v: f64| ((v * scale / 2.0).round() * 2.0).max(2.0);
                let prefix = if tone_map.is_empty() { String::new() } else { format!("{tone_map},") };
                let filter = format!("{prefix}scale={}:{}", even(w), even(h));
                let mut args = vec!["-y", "-v", "error", "-nostats", "-progress", "pipe:1",
                    "-filter_threads", "2", "-threads", "2", "-i", &path, "-map", "0:V:0", "-map", "0:a:0?",
                    "-vf", &filter, "-g", "15", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough",
                    "-enc_time_base:v", "-1", "-c:a", "aac", "-ac", "2", "-b:a", "128k", "-movflags", "+faststart"];
                if !tone_map.is_empty() { args.extend(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]); }
                let run = |encoder: &[&str]| {
                    let out = tmp.to_string_lossy();
                    let args = args.iter().copied().chain(encoder.iter().copied()).chain(["-f", "mp4", out.as_ref()])
                        .map(str::to_owned).collect::<Vec<_>>();
                    encode_media_proxy(&app, &state.media_proxy, &args, m["dur"].as_f64().unwrap_or(0.0), &job)
                };
                if !cfg!(target_os = "macos") || run(&["-c:v", "h264_videotoolbox", "-allow_sw", "0", "-realtime", "1", "-b:v", if high { "4M" } else { "2M" }]).is_err() {
                    run(&["-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-threads", "2"])?;
                }
                if media_source_key(&path)? != source_key { return Err("Source changed".into()); }
            }
            Ok(())
        })();
        let mut active = state.media_proxy.lock().map_err(err)?;
        let cancelled = active.take().is_none_or(|job| job.cancelled);
        let result = if cancelled { Err("cancelled".into()) } else {
            result.and_then(|()| if cached { Ok(()) } else { std::fs::rename(&tmp, &out).map_err(err) })
        };
        if result.is_err() { let _ = std::fs::remove_file(&tmp); }
        result?;
        let path = out.to_string_lossy().into_owned();
        srv.allow(&path);
        Ok(path)
    }).await.map_err(err)?
}

#[tauri::command]
fn cancel_media_proxy(state: State<AppState>, job: String) {
    if let Ok(mut active) = state.media_proxy.lock() { if let Some(active) = active.as_mut().filter(|a| a.id == job) {
        active.cancelled = true;
        if let Some(child) = &mut active.child { let _ = child.kill(); }
    }}
}

/// FFmpeg's raw stdout for motion tracking and timeline thumbnails.
#[tauri::command]
async fn gray_frames(args: Vec<String>, background: Option<bool>) -> R<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = sidecar("ffmpeg");
        let mut cmd = if background == Some(true) { background_command(&ffmpeg) } else { command(&ffmpeg) };
        let out = cmd.args(&args).stdin(Stdio::null()).output().map_err(err)?;
        if !out.status.success() { return Err(tail(&String::from_utf8_lossy(&out.stderr))); }
        Ok(tauri::ipc::Response::new(out.stdout))
    }).await.map_err(err)?
}

/// Read and remove a file returned by the native media picker.
#[tauri::command]
async fn picked_file_bytes(app: AppHandle, path: String) -> R<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = std::path::PathBuf::from(path).canonicalize().map_err(err)?;
        let mut allowed = false;
        for root in [app.path().temp_dir().map_err(err)?, app.path().cache_dir().map_err(err)?, std::env::temp_dir()] {
            if root.canonicalize().map(|r| canonical.starts_with(r)).unwrap_or(false) { allowed = true; break; }
        }
        if !allowed { return Err("picked file is outside app temporary storage".into()); }
        let bytes = std::fs::read(&canonical).map_err(err)?;
        std::fs::remove_file(&canonical).map_err(err)?;
        Ok(tauri::ipc::Response::new(bytes))
    }).await.map_err(err)?
}

static FX_NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Process whole-source audio into a FLAC shared by preview and export.
/// Voice clean-up uses DeepFilterNet. Legacy keys request RNNoise (d), loudness normalization (n), or extraction (x).
#[tauri::command]
async fn audio_fx(app: AppHandle, srv: State<'_, Arc<MediaServer>>, path: String, fx: String, job: Option<String>) -> R<String> {
    if fx.starts_with("voice:") {
        let path = voice_clean::prepare(app, path, fx, job).await?.to_string_lossy().into_owned();
        srv.allow(&path);
        return Ok(path);
    }
    use std::hash::{Hash, Hasher};
    let mut chain = vec![];
    if fx.contains('d') { chain.push("highpass=f=70,arnndn=m=rnnoise.rnnn"); }
    if fx.contains('n') { chain.push("loudnorm=I=-14:TP=-1.5:LRA=11,aformat=sample_rates=48000"); }
    if fx == "x" { chain.push("anull"); } // plain sound track, for the preview's Web Audio playback
    if chain.is_empty() { return Err("no audio effect".into()); }
    let af = chain.join(",");
    let meta = std::fs::metadata(&path).map_err(err)?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (&path, meta.len(), meta.modified().ok(), &af).hash(&mut h);
    let dir = app.path().app_data_dir().map_err(err)?.join("denoise");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let out = dir.join(format!("{:016x}.flac", h.finish()));
    let res = app.path().resource_dir().map_err(err)?;
    let o = out.clone();
    if !out.exists() {
        tauri::async_runtime::spawn_blocking(move || -> R<()> {
            // unique per call: two concurrent calls for the same key must not share a temp file
            let n = FX_NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let tmp = o.with_extension(format!("{}-{n}.part.flac", std::process::id()));
            // relative model path: Windows drive colons would need escaping inside the filter string
            let result = (|| -> R<()> {
                let r = command(&sidecar("ffmpeg")).current_dir(&res)
                    .args(["-hide_banner", "-y", "-i", &path, "-vn", "-af", &af, "-c:a", "flac"])
                    .arg(&tmp).stdin(Stdio::null()).output().map_err(err)?;
                if !r.status.success() { return Err(tail(&String::from_utf8_lossy(&r.stderr))); }
                std::fs::rename(&tmp, &o).map_err(err)
            })();
            if result.is_err() { let _ = std::fs::remove_file(&tmp); }
            result
        }).await.map_err(err)??;
    }
    let s = out.to_string_lossy().into_owned();
    srv.allow(&s);
    Ok(s)
}

#[derive(serde::Deserialize)]
struct MulticamInput {
    path: String,
    start: f64,
    duration: f64,
    audio: bool,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct MulticamMatch {
    offset: f64,
    confidence: f64,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct MulticamSync {
    audio: Option<usize>,
    matches: Vec<MulticamMatch>,
}

fn multicam_energy(input: &MulticamInput) -> Vec<f64> {
    use multicam_sync::FRAME;
    if !input.audio { return Vec::new(); }
    let Ok(mut child) = command(&sidecar("ffmpeg")).args([
        "-v", "error", "-nostdin", "-ss", &input.start.to_string(), "-i", &input.path,
        "-t", &input.duration.min(180.0).to_string(), "-map", "0:a:0", "-vn", "-ac", "1",
        "-af", "aresample=8000:async=1:first_pts=0", "-f", "s16le", "pipe:1",
    ]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else {
        return Vec::new();
    };
    let mut energy = Vec::new();
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut frame = [0; FRAME * 2];
    while reader.read_exact(&mut frame).is_ok() {
        let power: f64 = frame.chunks_exact(2).map(|p| {
            (i16::from_le_bytes([p[0], p[1]]) as f64 / 32768.0).powi(2)
        }).sum();
        energy.push(power / FRAME as f64);
    }
    if child.wait().is_ok_and(|status| status.success()) { energy } else { Vec::new() }
}

#[tauri::command]
async fn sync_multicam(app: AppHandle, inputs: Vec<MulticamInput>, reference: Option<usize>, align: bool) -> R<MulticamSync> {
    if !(2..=9).contains(&inputs.len()) || reference.is_some_and(|i| !inputs.get(i).is_some_and(|a| a.audio))
        || inputs.iter().any(|i| !i.start.is_finite() || i.start < 0.0 || !i.duration.is_finite() || i.duration <= 0.0) {
        return Err("Invalid multicam inputs".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _job = state.multicam_sync.lock().map_err(err)?;
        let cache = app.path().app_cache_dir().map_err(err)?.join("multicam-sync");
        let sources: Vec<_> = inputs.iter().map(|i| {
            (media_source_key(&i.path).ok(), i.start.to_bits(), i.duration.to_bits(), i.audio)
        }).collect();
        let cacheable = sources.iter().all(|s| s.0.is_some());
        let file = cache.join(format!("{}.json", proxy_hash((1, &sources, reference, align))));
        if cacheable {
            if let Some(hit) = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()) {
                return Ok(hit);
            }
        }
        let energy: Vec<_> = inputs.iter().map(multicam_energy).collect();
        let audio = reference.or_else(|| inputs.iter().enumerate().filter(|(_, i)| i.audio)
            .max_by(|(a, _), (b, _)| {
                let rank = |i: usize| energy[i].iter().sum::<f64>();
                rank(*a).total_cmp(&rank(*b)).then_with(|| inputs[*a].duration.total_cmp(&inputs[*b].duration))
            }).map(|(i, _)| i));
        let env: Vec<_> = if align { energy.iter().map(|e| multicam_sync::envelope(e)).collect() } else { Vec::new() };
        let matches = energy.iter().enumerate().map(|(i, e)| {
            let (offset, confidence) = match audio.filter(|_| align) {
                Some(r) if r != i => multicam_sync::correlate(&env[r], &env[i], 60 * multicam_sync::HZ),
                Some(_) if e.iter().any(|v| *v > 1e-8) => (0.0, 1.0),
                _ => (0.0, 0.0),
            };
            MulticamMatch { offset, confidence }
        }).collect();
        let result = MulticamSync { audio, matches };
        if cacheable && inputs.iter().zip(&energy).all(|(i, e)| !i.audio || !e.is_empty())
            && inputs.iter().zip(&sources).all(|(i, s)| media_source_key(&i.path).ok() == s.0) {
            if let Ok(bytes) = serde_json::to_vec(&result) {
                if std::fs::create_dir_all(&cache).is_ok() { let _ = std::fs::write(file, bytes); }
            }
        }
        Ok(result)
    }).await.map_err(err)?
}

#[tauri::command]
async fn speech_regions(app: AppHandle, path: String, threshold_db: Option<f64>, silences: Option<bool>) -> R<Vec<(f64, f64)>> {
    use std::hash::{Hash, Hasher};
    let dir = app.path().app_data_dir().map_err(err)?.join("speech");
    tauri::async_runtime::spawn_blocking(move || {
        const FILTER: &str = "aresample=16000:async=1:first_pts=0,silencedetect=n=-38dB:d=0.20";
        let silence = silences.unwrap_or(false);
        let custom;
        let filter = if silence {
            let db = threshold_db.filter(|db| db.is_finite()).unwrap_or(-40.0).clamp(-100.0, 0.0);
            custom = format!("aresample=16000:async=1:first_pts=0,silencedetect=n={db}dB:d=0.001");
            custom.as_str()
        } else { FILTER };
        static SCAN: Mutex<()> = Mutex::new(());
        let _scan = SCAN.lock().unwrap();
        let meta = std::fs::metadata(&path).map_err(err)?;
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&path, meta.len(), meta.modified().ok(), filter).hash(&mut h);
        let out = dir.join(format!("{:016x}.json", h.finish()));
        if let Ok(data) = std::fs::read(&out) {
            if let Ok(regions) = serde_json::from_slice(&data) { return Ok(regions); }
        }
        let result = command(&sidecar("ffmpeg")).args([
            "-hide_banner", "-nostats", "-progress", "pipe:1", "-i", &path,
            "-map", "0:a:0", "-af", filter, "-f", "null", "-",
        ]).stdin(Stdio::null()).output().map_err(err)?;
        let log = String::from_utf8_lossy(&result.stderr);
        if !result.status.success() { return Err(tail(&log)); }
        let progress = String::from_utf8_lossy(&result.stdout);
        let dur = progress.lines().rev().filter_map(|l| l.strip_prefix("out_time_us=")?.parse::<f64>().ok())
            .next().unwrap_or(0.0) / 1e6;
        let mut regions = Vec::new();
        let mut start: f64 = 0.0;
        for line in log.lines() {
            if let Some((_, end)) = line.split_once("silence_start: ") {
                if let Ok(end) = end.trim().parse::<f64>() {
                    if end.min(dur) > start { regions.push((start, end.min(dur))); }
                    start = dur;
                }
            }
            if let Some((_, end)) = line.split_once("silence_end: ") {
                if let Some(end) = end.split_whitespace().next().and_then(|s| s.parse::<f64>().ok()) {
                    start = end.clamp(0.0, dur);
                }
            }
        }
        if dur > start { regions.push((start, dur)); }
        if silence {
            let mut at = 0.0;
            let mut gaps = Vec::new();
            for (a, b) in regions {
                if a > at { gaps.push((at, a)); }
                at = b;
            }
            if dur > at { gaps.push((at, dur)); }
            regions = gaps;
        }
        std::fs::create_dir_all(&dir).map_err(err)?;
        let tmp = out.with_extension(format!("{}.part", std::process::id()));
        std::fs::write(&tmp, serde_json::to_vec(&regions).map_err(err)?).map_err(err)?;
        std::fs::rename(&tmp, &out).map_err(err)?;
        Ok(regions)
    }).await.map_err(err)?
}

fn remove_model_file(path: &Path) -> R<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(err),
    }
}

#[tauri::command]
fn model_remove(app: AppHandle, model: String) -> R<()> {
    remove_model_file(&model_path(&app, &model)?)
}

/// Anything smaller is a partial download, not a model: the smallest whisper model
/// served here is several hundred MB.
const MODEL_MIN_BYTES: u64 = 100_000_000;

/// Generous per-model ceiling, enforced while downloading so a missing or lying
/// Content-Length cannot fill the disk. Well above each model's real size.
fn model_max_bytes(model: &str) -> u64 {
    match model {
        "small" => 1_000_000_000,
        "large-v3-turbo-q5_0" => 1_000_000_000,
        "large-v3-turbo" => 2_000_000_000,
        "large-v3-q5_0" => 2_000_000_000,
        _ => 0,
    }
}

#[tauri::command]
fn model_ready(app: AppHandle, model: String) -> R<bool> {
    let path = model_path(&app, &model)?;
    match std::fs::metadata(&path) {
        Ok(m) if m.len() >= MODEL_MIN_BYTES => Ok(true),
        // Too small to be a model: clear the partial so the next download starts clean.
        Ok(_) => { let _ = std::fs::remove_file(&path); Ok(false) }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command]
async fn model_download(app: AppHandle, model: String) -> R<()> {
    #[cfg(target_os = "ios")]
    ASR_STOP.store(false, std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        let file = model_path(&app, &model)?;
        let max = model_max_bytes(&model);
        std::fs::create_dir_all(file.parent().unwrap()).map_err(err)?;
        let res = ureq::get(&format!("{MODEL_BASE}ggml-{model}.bin")).call().map_err(err)?;
        let expected: Option<u64> = res.header("content-length").and_then(|s| s.parse().ok());
        if let Some(t) = expected.filter(|t| *t > max) { return Err(format!("model too large ({t} bytes)")); }
        let total = expected.map(|t| t as f64).unwrap_or(0.0);
        let part = file.with_extension("part");
        let mut w = std::fs::File::create(&part).map_err(err)?;
        let mut r = res.into_reader();
        let mut buf = vec![0u8; 1 << 16];
        let (mut got, mut last) = (0u64, 0f64);
        let result = (|| -> R<()> {
            loop {
                let n = r.read(&mut buf).map_err(err)?;
                if n == 0 { break; }
                got = got.checked_add(n as u64).ok_or("model too large")?;
                if got > max { return Err(format!("model download exceeds {max} bytes")); }
                #[cfg(target_os = "ios")]
                if ASR_STOP.load(std::sync::atomic::Ordering::Relaxed) { return Err("cancelled".into()); }
                w.write_all(&buf[..n]).map_err(err)?;
                if total > 0.0 && got as f64 / total - last > 0.005 {
                    last = got as f64 / total;
                    let _ = app.emit("progress", json!({ "label": "model", "p": last }));
                }
            }
            w.flush().map_err(err)
        })();
        drop(w);
        if let Err(e) = result {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
        if let Some(t) = expected {
            if got != t {
                let _ = std::fs::remove_file(&part);
                return Err(format!("Download incomplete ({got} of {t} bytes)"));
            }
        }
        if let Err(e) = std::fs::rename(&part, &file) {
            let _ = std::fs::remove_file(&part);
            return Err(err(e));
        }
        Ok(())
    }).await.map_err(err)?
}

// ---------- fonts ----------
// Pick samples from the Unicode cmap so the webview never has to substitute a preview glyph.
fn system_font_sample(data: &[u8], index: u32, name: &str) -> Option<String> {
    let face = ttf_parser::Face::parse(data, index).ok()?;
    let supports = |text: &str| text.chars().filter(|c| !c.is_whitespace()).all(|c| face.glyph_index(c).is_some());
    match (supports("Aa"), supports("أبجد هوز")) {
        (true, true) => return Some("Aa أبجد هوز".into()),
        (true, false) => return Some("Aa".into()),
        (false, true) => return Some("أبجد هوز".into()),
        _ => {}
    }
    if supports(name) { return Some(name.chars().take(8).collect()); }
    // Other scripts: a few direct glyph lookups; walking the whole cmap of every installed face is too slow.
    ["αβγ", "абв", "אבג", "कखग", "กขค", "あいう", "漢字", "한글"].into_iter().find(|t| supports(t)).map(String::from)
}

// Families installed on this computer, with the exact face and its supported preview text.
#[tauri::command]
async fn system_fonts(srv: State<'_, Arc<MediaServer>>) -> Result<Value, ()> {
    let srv = srv.inner().clone();
    Ok(tauri::async_runtime::spawn_blocking(move || {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let mut fams: std::collections::BTreeMap<String, (String, Vec<Value>)> = Default::default();
        for f in db.faces() {
            let Some(name) = f.families.first().map(|x| x.0.clone()).filter(|n| !n.starts_with('.')) else { continue };
            let path = match &f.source { fontdb::Source::File(p) => p.clone(), fontdb::Source::SharedFile(p, _) => p.clone(), _ => continue };
            let e = fams.entry(name.to_lowercase()).or_insert_with(|| (name.clone(), vec![]));
            let (collection, sample) = db.with_face_data(f.id, |data, index| {
                (data.starts_with(b"ttcf"), system_font_sample(data, index, &name))
            }).unwrap_or((f.index > 0, None));
            let p = path.to_string_lossy().into_owned();
            srv.allow(&p);
            e.1.push(json!({ "path": p, "index": f.index, "collection": collection, "sample": sample,
                "weight": f.weight.0, "italic": f.style != fontdb::Style::Normal }));
        }
        Value::Array(fams.into_values().map(|(n, files)| json!({ "family": n, "files": files })).collect())
    }).await.unwrap_or(Value::Array(vec![])))
}

// Autosave target for projects that were never saved to a file.
#[tauri::command]
fn recovery_path(app: AppHandle) -> R<String> {
    let dir = app.path().app_data_dir().map_err(err)?.join("recovery");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join("autosave.maqto").to_string_lossy().into_owned())
}

fn fonts_dir(app: &AppHandle) -> R<PathBuf> { Ok(app.path().app_data_dir().map_err(err)?.join("fonts")) }

// Google Fonts families downloaded inside the app: { family: [file paths] }.
#[tauri::command]
fn fonts_downloaded(app: AppHandle) -> R<Value> {
    let mut out = serde_json::Map::new();
    let Ok(rd) = std::fs::read_dir(fonts_dir(&app)?) else { return Ok(Value::Object(out)) };
    for d in rd.flatten() {
        let fam = d.file_name().to_string_lossy().to_string();
        let files: Vec<String> = std::fs::read_dir(d.path()).map(|r| r.flatten().map(|f| f.path())
            .filter(|p| p.extension().map_or(false, |e| e == "ttf" || e == "otf")).map(|p| p.to_string_lossy().to_string()).collect()).unwrap_or_default();
        if !files.is_empty() { out.insert(fam, json!(files)); }
    }
    Ok(Value::Object(out))
}

// Download one Google Fonts family (its download manifest lists the file URLs) into the app's font folder.
#[tauri::command]
async fn font_fetch(app: AppHandle, family: String) -> R<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        if family.contains('/') || family.contains('\\') || family.contains("..") { return Err("bad family".into()); }
        let url = format!("https://fonts.google.com/download/list?family={}", family.replace(' ', "%20"));
        let body = ureq::get(&url).call().map_err(err)?.into_string().map_err(err)?;
        let j: Value = serde_json::from_str(body.trim_start_matches(")]}'").trim_start()).map_err(err)?;
        let refs = j["manifest"]["fileRefs"].as_array().cloned().unwrap_or_default();
        let name = |r: &Value| r["filename"].as_str().unwrap_or("").to_string();
        let upright: Vec<&Value> = refs.iter().filter(|r| { let n = name(r); n.ends_with(".ttf") && !n.to_lowercase().contains("italic") }).collect();
        let var: Vec<&Value> = upright.iter().copied().filter(|r| { let n = name(r); !n.starts_with("static/") && (n.contains('[') || n.contains("VariableFont")) }).take(1).collect();
        // no variable font: base optical size statics in regular / bold / black (skip Family_24pt-…)
        let pick = if var.is_empty() { upright.into_iter().filter(|r| { let n = name(r); !n.contains("pt-") && ["-Regular.", "-Bold.", "-Black."].iter().any(|w| n.contains(w)) }).collect() } else { var };
        if pick.is_empty() { return Err("no font files".into()); }
        let dir = fonts_dir(&app)?.join(&family);
        let part = dir.with_extension("part");
        let _ = std::fs::remove_dir_all(&part);
        std::fs::create_dir_all(&part).map_err(err)?;
        for r in &pick {
            let u = r["url"].as_str().ok_or("bad manifest")?;
            if !u.starts_with("https://fonts.gstatic.com/") { return Err("unexpected font host".into()); }
            let file = Path::new(&name(r)).file_name().ok_or("bad name")?.to_os_string();
            let mut rd = ureq::get(u).call().map_err(err)?.into_reader();
            let mut w = std::fs::File::create(part.join(file)).map_err(err)?;
            std::io::copy(&mut rd, &mut w).map_err(err)?;
        }
        for f in j["manifest"]["files"].as_array().cloned().unwrap_or_default() {
            let n = name(&f);
            if n.contains("OFL") || n.contains("LICENSE") { let _ = std::fs::write(part.join(Path::new(&n).file_name().unwrap()), f["contents"].as_str().unwrap_or("")); }
        }
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&part, &dir).map_err(err)?;
        let files = std::fs::read_dir(&dir).map_err(err)?.flatten().map(|f| f.path())
            .filter(|p| p.extension().map_or(false, |e| e == "ttf")).map(|p| p.to_string_lossy().to_string()).collect();
        Ok(files)
    }).await.map_err(err)?
}

#[cfg(not(all(target_os = "macos", feature = "mas")))]
fn find_whisper() -> Option<PathBuf> {
    // shortcut: falls back to a system whisper.cpp (brew install whisper-cpp); bundle whisper-cli as a sidecar before wide release.
    let bundled = sidecar("whisper-cli");
    #[cfg(feature = "mas")]
    return bundled.exists().then_some(bundled);
    #[cfg(not(feature = "mas"))]
    if bundled.exists() { return Some(bundled); }
    #[cfg(not(feature = "mas"))]
    let mut dirs: Vec<PathBuf> = vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    #[cfg(not(feature = "mas"))]
    if let Some(p) = std::env::var_os("PATH") { dirs.extend(std::env::split_paths(&p)); }
    #[cfg(not(feature = "mas"))]
    dirs.into_iter().map(|d| d.join(exe_name("whisper-cli"))).find(|p| p.exists())
}

#[tauri::command]
#[cfg(not(all(target_os = "macos", feature = "mas")))]
async fn transcribe(app: AppHandle, id: u32, audio_args: Vec<String>, lang: String, model: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let whisper = find_whisper().ok_or("whisper")?;
        let dir = work_dir(&state, id)?;
        let a = app.clone();
        let _ = a.emit("progress", json!({ "label": "audio", "p": 0 }));
        let r = (|| {
            run_job(&state, &sidecar("ffmpeg"), &audio_args, |_| {})?;
            let base = dir.join("out");
            let threads = std::thread::available_parallelism().map(|n| n.get().clamp(2, 8)).unwrap_or(4).to_string();
            // DTW token times (-dtw, needs -nfa, read from -ojf): plain whisper word times run up to ~0.8 s early.
            let dtw = if model.starts_with("large-v3-turbo") { "large.v3.turbo" } else if model.starts_with("large-v3") { "large.v3" } else { "small" };
            let args: Vec<String> = ["-m", &model_path(&app, &model)?.to_string_lossy(), "-f", &dir.join("mix.wav").to_string_lossy(),
                "-l", &lang, "-ml", "1", "-sow", "-oj", "-ojf", "-nfa", "-dtw", dtw, "-of", &base.to_string_lossy(), "-t", &threads, "-pp", "-np"]
                .iter().map(|s| s.to_string()).collect();
            let a2 = a.clone();
            run_job(&state, &whisper, &args, move |l| {
                if let Some(i) = l.find("progress =") {
                    if let Ok(p) = l[i + 10..].trim().trim_end_matches('%').trim().parse::<f64>() {
                        let _ = a2.emit("progress", json!({ "label": "asr", "p": p / 100.0 }));
                    }
                }
            })?;
            std::fs::read_to_string(base.with_extension("json")).map_err(err)
        })();
        if let Some(d) = state.dirs.lock().unwrap().remove(&id) { let _ = std::fs::remove_dir_all(d); }
        r
    }).await.map_err(err)?
}

#[tauri::command]
#[cfg(all(target_os = "macos", feature = "mas"))]
async fn transcribe(app: AppHandle, id: u32, audio_args: Vec<String>, lang: String, model: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        use whisper_rs::*;
        use std::sync::atomic::Ordering;
        let state = app.state::<AppState>();
        state.whisper_cancel.store(false, Ordering::Relaxed);
        let dir = work_dir(&state, id)?;
        let _ = app.emit("progress", json!({ "label": "audio", "p": 0 }));
        let r = (|| {
            run_job(&state, &sidecar("ffmpeg"), &audio_args, |_| {})?;
            if state.whisper_cancel.load(Ordering::Relaxed) { return Err("cancelled".into()); }
            // Decode the produced WAV into the exact input format whisper-rs expects.
            let pcm_path = dir.join("mix-f32le.pcm");
            let convert: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-i"]
                .iter().map(|s| s.to_string()).chain([
                    dir.join("mix.wav").to_string_lossy().into_owned(), "-f".into(), "f32le".into(),
                    "-acodec".into(), "pcm_f32le".into(), "-ar".into(), "16000".into(), "-ac".into(), "1".into(),
                    pcm_path.to_string_lossy().into_owned()
                ]).collect();
            run_job(&state, &sidecar("ffmpeg"), &convert, |_| {})?;
            let bytes = std::fs::read(&pcm_path).map_err(err)?;
            let pcm: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
            let mut cp = WhisperContextParameters::default();
            // DTW timing is incompatible with flash attention; keep the CLI's -nfa behavior.
            cp.flash_attn(false);
            cp.dtw_parameters(DtwParameters { mode: DtwMode::ModelPreset {
                model_preset: if model.starts_with("large-v3-turbo") { DtwModelPreset::LargeV3Turbo }
                    else if model.starts_with("large-v3") { DtwModelPreset::LargeV3 } else { DtwModelPreset::Small }
            }, ..Default::default() });
            let ctx = WhisperContext::new_with_params(model_path(&app, &model)?, cp).map_err(err)?;
            let mut st = ctx.create_state().map_err(err)?;
            let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            p.set_language(Some(&lang));
            p.set_max_len(1);
            p.set_split_on_word(true);
            p.set_token_timestamps(true);
            p.set_print_progress(false);
            p.set_print_realtime(false);
            p.set_print_special(false);
            p.set_print_timestamps(false);
            p.set_n_threads(std::thread::available_parallelism().map(|n| n.get().clamp(2, 8)).unwrap_or(4) as i32);
            let app_progress = app.clone();
            p.set_progress_callback_safe(move |q| { let _ = app_progress.emit("progress", json!({ "label": "asr", "p": q as f64 / 100.0 })); });
            // no abort callback: whisper-rs 0.16's set_abort_callback_safe casts its boxed closure to the wrong type
            // and reads garbage, so whisper aborts at once (error -6). Cancel is checked after the run instead.
            st.full(p, &pcm).map_err(err)?;
            if state.whisper_cancel.load(Ordering::Relaxed) { return Err("cancelled".into()); }
            let mut segs = Vec::new();
            for i in 0..st.full_n_segments() {
                let Some(s) = st.get_segment(i) else { continue };
                let tokens: Vec<Value> = (0..s.n_tokens()).filter_map(|j| s.get_token(j))
                    .map(|t| {
                        let d = t.token_data();
                        json!({ "text": t.to_str_lossy().map(|x| x.into_owned()).unwrap_or_default(), "t_dtw": d.t_dtw, "t0": d.t0, "t1": d.t1 })
                    }).collect();
                segs.push(json!({ "text": s.to_str_lossy().map(|x| x.into_owned()).unwrap_or_default(),
                    "offsets": { "from": s.start_timestamp() * 10, "to": s.end_timestamp() * 10 }, "tokens": tokens }));
            }
            Ok(json!({ "transcription": segs }).to_string())
        })();
        if let Some(d) = state.dirs.lock().unwrap().remove(&id) { let _ = std::fs::remove_dir_all(d); }
        r
    }).await.map_err(err)?
}

// Dev builds only: MAQTO_DEMO="a.mp4;b.wav" preloads media, MAQTO_DEMO_EXPORT=out.mp4 exports it. Lets tests drive the app.
#[tauri::command]
fn dev_demo() -> Value {
    if !cfg!(debug_assertions) { return json!({}); }
    let paths: Vec<String> = std::env::var("MAQTO_DEMO").unwrap_or_default().split(';').filter(|s| !s.is_empty()).map(String::from).collect();
    json!({ "paths": paths, "export": std::env::var("MAQTO_DEMO_EXPORT").ok() })
}

#[tauri::command]
fn dev_log(msg: String) {
    if cfg!(debug_assertions) { eprintln!("[web] {msg}"); }
}

fn cleanup(st: &AppState, recorder: &record::Recorder) {
    if let Ok(mut slot) = st.job.lock() { if let Some(mut c) = slot.take() { let _ = c.kill(); } }
    if let Ok(mut jobs) = PX_JOBS.lock() { for (_, slot) in jobs.drain() { if let Ok(mut slot) = slot.lock() { if let Some(mut c) = slot.take() { let _ = c.kill(); } } } }
    if let Ok(mut active) = st.media_proxy.lock() { if let Some(job) = active.as_mut() { job.cancelled = true; if let Some(child) = job.child.as_mut() { let _ = child.kill(); } } }
    mblur::cleanup(); stabilize::cleanup(); scenes::cleanup(); assistant::cleanup();
    depth::cleanup(); upscale::cleanup(); migan::cleanup(); sam2::cleanup(); translation::cleanup();
    piper::cleanup(); voice_clean::cleanup(); stems::cleanup();
    matte::cleanup(); rife::cleanup(); mcp::cleanup();
    // those workers poll their stop flag every 40-150 ms and kill their own ffmpeg/tool; give them that time before exit
    std::thread::sleep(std::time::Duration::from_millis(300));
    recorder.cleanup();
    if let Ok(mut dirs) = st.dirs.lock() { for (_, d) in dirs.drain() { let _ = std::fs::remove_dir_all(d); } }
}

#[tauri::command]
fn splash_show(app: AppHandle) {
    if let Some(s) = app.get_webview_window("splash") { let _ = s.show(); }
}

#[tauri::command]
fn splash_done(app: AppHandle) {
    // show the editor even if the splash window is already gone, so launch never stalls
    if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.set_focus(); }
    if let Some(s) = app.get_webview_window("splash") { let _ = s.destroy(); }
}

#[tauri::command]
fn path_exists(path: String) -> bool { Path::new(&path).exists() }

#[tauri::command]
fn quit_app(app: AppHandle, state: State<AppState>) {
    app.state::<reframe::Reframe>().cancel(None);
    cleanup(&state, &app.state::<record::Recorder>());
    app.exit(0);
}

// macOS app menu. Our own Quit item (Cmd+Q) goes through the page so it can offer to save first;
// the stock Quit terminates without an event we can hold.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu};
    let quit = MenuItem::with_id(app, "quit", "Quit Maqto", true, Some("CmdOrCtrl+Q"))?;
    let shortcuts = MenuItem::with_id(app, "shortcuts", "Keyboard Shortcuts…", true, None::<&str>)?;
    let maqto = Submenu::with_items(app, "Maqto", true, &[
        &P::about(app, None, None)?, &shortcuts, &P::separator(app)?, &P::services(app, None)?, &P::separator(app)?,
        &P::hide(app, None)?, &P::hide_others(app, None)?, &P::show_all(app, None)?, &P::separator(app)?, &quit,
    ])?;
    // The webview owns editor accelerators so rebinding also releases the old keys.
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let file = Submenu::with_items(app, "File", true, &[
        &item("new", "New Project")?, &item("open", "Open…")?, &P::separator(app)?,
        &item("save", "Save")?, &item("saveAs", "Save As…")?, &P::separator(app)?,
        &item("import", "Import Media…")?, &item("export", "Export Video…")?,
        &P::separator(app)?, &item("importTimeline", "Import Timeline…")?, &item("exportTimeline", "Export Timeline As…")?,
    ])?;
    let edit = Submenu::with_items(app, "Edit", true, &[
        &P::undo(app, None)?, &P::redo(app, None)?, &P::separator(app)?,
        &P::cut(app, None)?, &P::copy(app, None)?, &P::paste(app, None)?, &P::select_all(app, None)?,
    ])?;
    let workspaces = MenuItem::with_id(app, "workspaces", "Workspaces", true, None::<&str>)?;
    let window = Submenu::with_items(app, "Window", true, &[
        &P::minimize(app, None)?, &P::maximize(app, None)?, &P::fullscreen(app, None)?,
        &P::separator(app)?, &workspaces,
    ])?;
    Menu::with_items(app, &[&maqto, &file, &edit, &window])
}

/// iOS: the exported video goes into the Photos library (Info.plist has NSPhotoLibraryAddUsageDescription)
///
/// Each save gets its own sender, keyed by an id carried in the save's
/// contextInfo pointer. The callback removes only its own id, so overlapping
/// saves cannot overwrite each other and a late callback (after a timeout)
/// finds no entry and is dropped instead of answering a newer save.
#[cfg(target_os = "ios")]
static SAVE_PENDING: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<u64, std::sync::mpsc::Sender<Result<(), String>>>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "ios")]
fn save_pending(
) -> &'static std::sync::Mutex<std::collections::HashMap<u64, std::sync::mpsc::Sender<Result<(), String>>>>
{
    SAVE_PENDING.get_or_init(Default::default)
}

#[cfg(target_os = "ios")]
static SAVE_NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// iOS: per-save context passed as the contextInfo pointer of
/// UISaveVideoAtPathToSavedPhotosAlbum and recovered in the callback.
#[cfg(target_os = "ios")]
struct SaveContext {
    id: u64,
    path: std::path::PathBuf,
}

/// iOS: the exported video goes into the Photos library (Info.plist has NSPhotoLibraryAddUsageDescription)
#[cfg(target_os = "ios")]
objc2::define_class!(
    #[unsafe(super(objc2::runtime::NSObject))]
    #[name = "MaqtoSaveDelegate"]
    struct MaqtoSaveDelegate;
    impl MaqtoSaveDelegate {
        // UISaveVideoAtPathToSavedPhotosAlbum callback: Photos is done reading the file here,
        // so the temp file is deleted now (both on success and on failure).
        #[unsafe(method(video:didFinishSavingWithError:contextInfo:))]
        fn _video_did_finish(
            &self,
            _video_path: *mut std::ffi::c_void,
            error: *mut std::ffi::c_void,
            context: *mut std::ffi::c_void,
        ) {
            let ctx = if context.is_null() {
                None
            } else {
                Some(unsafe { Box::from_raw(context as *mut SaveContext) })
            };
            let Some(ctx) = ctx else { return };
            let _ = std::fs::remove_file(&ctx.path);
            let result = if error.is_null() {
                Ok(())
            } else {
                Err(unsafe { &*(error as *const objc2_foundation::NSError) }
                    .localizedDescription()
                    .to_string())
            };
            // Only this save's entry is removed; a late callback after a
            // timeout finds no entry and its result is dropped.
            if let Ok(mut pending) = save_pending().lock() {
                if let Some(tx) = pending.remove(&ctx.id) { let _ = tx.send(result); }
            }
        }
    }
);

/// iOS: the exported video goes into the Photos library (Info.plist has NSPhotoLibraryAddUsageDescription)
///
/// Async so the Photos callback (which runs on the main thread) is never
/// blocked by the wait: the UIKit call is dispatched to the main thread like
/// the auth commands, and the answer is awaited off it with spawn_blocking.
#[tauri::command]
async fn save_to_photos(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        use objc2::ClassType as _;
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no video data".into()) };
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let path = std::env::temp_dir().join(format!("maqto-{ms}.mp4"));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        let id = SAVE_NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (tx, rx) = std::sync::mpsc::channel();
        if save_pending().lock().map(|mut pending| { pending.insert(id, tx); }).is_err() {
            let _ = std::fs::remove_file(&path);
            return Err("saving to Photos failed".into());
        }
        // The UIKit save must run on the main thread; the callback below
        // answers this save's channel entry from that same thread.
        let main_path = path.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || unsafe {
                use objc2_foundation::NSString;
                let s = NSString::from_str(&main_path.to_string_lossy());
                #[link(name = "UIKit", kind = "framework")]
                extern "C" {
                    fn UIVideoAtPathIsCompatibleWithSavedPhotosAlbum(path: &NSString) -> bool;
                    fn UISaveVideoAtPathToSavedPhotosAlbum(path: &NSString, target: *const std::ffi::c_void, sel: objc2::runtime::Sel, ctx: *mut std::ffi::c_void);
                }
                if !UIVideoAtPathIsCompatibleWithSavedPhotosAlbum(&s) {
                    let _ = std::fs::remove_file(&main_path);
                    if let Ok(mut pending) = save_pending().lock() {
                        if let Some(tx) = pending.remove(&id) { let _ = tx.send(Err("Photos cannot take this video".into())); }
                    }
                    return;
                }
                let delegate: objc2::rc::Retained<MaqtoSaveDelegate> =
                    objc2::msg_send![MaqtoSaveDelegate::class(), new];
                let sel = objc2::sel!(video:didFinishSavingWithError:contextInfo:);
                let ctx = Box::into_raw(Box::new(SaveContext { id, path: main_path })) as *mut std::ffi::c_void;
                UISaveVideoAtPathToSavedPhotosAlbum(
                    &s,
                    &*delegate as *const MaqtoSaveDelegate as *const std::ffi::c_void,
                    sel,
                    ctx,
                );
                std::mem::forget(delegate);
            }));
            // A panic must still answer the waiter, or the command hangs.
            if result.is_err() {
                if let Ok(mut pending) = save_pending().lock() {
                    if let Some(tx) = pending.remove(&id) { let _ = tx.send(Err("saving to Photos failed".into())); }
                }
            }
        }) {
            if let Ok(mut pending) = save_pending().lock() { pending.remove(&id); }
            let _ = std::fs::remove_file(&path);
            return Err(e.to_string());
        }
        // Wait for Photos' answer off the main thread instead of returning
        // early: a silent failure used to look like a success. The temp file
        // goes away on every path (the callback also deletes it; the second
        // remove is a no-op). A timeout removes only this save's entry, so a
        // late callback cannot answer a newer save.
        let result = match tauri::async_runtime::spawn_blocking(move || match rx.recv_timeout(std::time::Duration::from_secs(120)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(mut pending) = save_pending().lock() { pending.remove(&id); }
                Err("saving to Photos timed out".into())
            }
            Err(_) => Err("saving to Photos failed".into()),
        }).await {
            Ok(r) => r,
            Err(e) => Err(e.to_string()),
        };
        let _ = std::fs::remove_file(&path);
        result
    }
    #[cfg(not(target_os = "ios"))]
    { let _ = app; let _ = request; Err("iOS only".into()) }
}

#[cfg(target_os = "ios")]
mod bg_export_native {
    use super::*;
    use block2::RcBlock;
    use objc2_ui_kit::UIApplication;
    use objc2_foundation::NSString;
    use objc2::{msg_send, runtime::{AnyClass, AnyObject}};
    use objc2_user_notifications::{UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest, UNNotificationSound, UNUserNotificationCenter};
    use std::sync::{Mutex, atomic::{AtomicBool, AtomicUsize, Ordering}};
    use objc2::MainThreadMarker;
    static TASK_ID: AtomicUsize = AtomicUsize::new(0);
    const BG_EXPORT_PREFIX: &str = "app.maqto.editor.export.";
    static BG_ENDED: AtomicBool = AtomicBool::new(false);
    // BGTask objects are main-thread confined. This wrapper exists only so the
    // static mutex is Send; all reads/writes below happen inside run_on_main_thread.
    struct MainThreadTask(objc2::rc::Retained<AnyObject>);
    unsafe impl Send for MainThreadTask {}
    static BG_TASK: Mutex<Option<MainThreadTask>> = Mutex::new(None);

    fn emit_expired(app: &AppHandle) {
        let _ = app.emit("bg-export", json!({"state":"expired"}));
    }

    unsafe fn complete_task(task: &AnyObject, success: bool) {
        let _: () = unsafe { msg_send![task, setTaskCompletedWithSuccess: success] };
    }

    // iOS 26 rejects registering the wildcard itself; each export registers its own
    // concrete identifier, which the Info.plist wildcard entry permits.
    unsafe fn register_continued_task(app: AppHandle, id: &str) -> bool {
        if AnyClass::get(c"BGContinuedProcessingTaskRequest").is_none() { return false; }
        {
            let Some(scheduler_class) = AnyClass::get(c"BGTaskScheduler") else { return false; };
            let scheduler: objc2::rc::Retained<AnyObject> = unsafe { msg_send![scheduler_class, sharedScheduler] };
            let app_for_handler = app.clone();
            // RcBlock copies this 'static closure to the heap. The callback only
            // sends the event and accesses the Send-wrapped slot on the main thread.
            let launch = RcBlock::new(move |task: *mut AnyObject| {
                if task.is_null() { eprintln!("BG continued export received a null task"); return; }
                let retained = unsafe { objc2::rc::Retained::retain(task) };
                let retained = match retained { Some(t) => t, None => { eprintln!("Could not retain BG continued export task"); return; } };
                if BG_ENDED.load(Ordering::SeqCst) {
                    unsafe { complete_task(&retained, false); }
                    return;
                }
                let progress: objc2::rc::Retained<AnyObject> = unsafe { msg_send![&*retained, progress] };
                let _: () = unsafe { msg_send![&*progress, setTotalUnitCount: 1000_i64] };
                let expiration_app = app_for_handler.clone();
                let expiration_task = retained.clone();
                let expiration = RcBlock::new(move || {
                    emit_expired(&expiration_app);
                    unsafe { complete_task(&expiration_task, false); }
                    if let Ok(mut slot) = BG_TASK.lock() { *slot = None; }
                });
                let _: () = unsafe { msg_send![&*retained, setExpirationHandler: &*expiration] };
                if let Ok(mut slot) = BG_TASK.lock() { *slot = Some(MainThreadTask(retained)); }
                else { eprintln!("Could not lock BG continued export task slot"); }
            });
            let identifier = NSString::from_str(id);
            let registered: bool = unsafe { msg_send![&*scheduler, registerForTaskWithIdentifier: &*identifier, usingQueue: std::ptr::null::<AnyObject>(), launchHandler: &*launch] };
            if !registered { eprintln!("BGTaskScheduler registration failed for {id}"); }
            registered
        }
    }

    unsafe fn submit_continued_task(app: AppHandle, title: &str) {
        let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let id = format!("{BG_EXPORT_PREFIX}{millis}");
        if !unsafe { register_continued_task(app, &id) } { return; }
        let (Some(request_class), Some(scheduler_class)) = (AnyClass::get(c"BGContinuedProcessingTaskRequest"), AnyClass::get(c"BGTaskScheduler")) else { return; };
        let identifier = NSString::from_str(&id);
        let title = NSString::from_str(title);
        let subtitle = NSString::from_str("Maqto");
        let request: objc2::rc::Allocated<AnyObject> = unsafe { msg_send![request_class, alloc] };
        let request: objc2::rc::Retained<AnyObject> = unsafe { msg_send![request, initWithIdentifier: &*identifier, title: &*title, subtitle: &*subtitle] };
        let _: () = unsafe { msg_send![&*request, setStrategy: 0_isize] };
        let scheduler: objc2::rc::Retained<AnyObject> = unsafe { msg_send![scheduler_class, sharedScheduler] };
        let mut error: *mut AnyObject = std::ptr::null_mut();
        let submitted: bool = unsafe { msg_send![&*scheduler, submitTaskRequest: &*request, error: &mut error] };
        if !submitted {
            let code: isize = if error.is_null() { -1 } else { unsafe { msg_send![error, code] } };
            eprintln!("BG continued export submit failed, code {code}"); // 1 = unavailable (simulator / unsupported device)
        }
        BG_ENDED.store(false, Ordering::SeqCst);
    }

    pub fn begin(app: AppHandle, title: String) -> R<()> {
        let handle = app.clone();
        handle.run_on_main_thread(move || {
            BG_ENDED.store(false, Ordering::SeqCst);
            let Some(mtm) = MainThreadMarker::new() else { return; };
            unsafe {
                let ui = UIApplication::sharedApplication(mtm);
                let a = app.clone();
                let expiration = RcBlock::new(move || {
                    emit_expired(&a);
                    let id = TASK_ID.swap(0, Ordering::SeqCst);
                    if id != 0 { if let Some(m) = MainThreadMarker::new() { UIApplication::sharedApplication(m).endBackgroundTask(id); } }
                });
                let name = NSString::from_str("Maqto video export");
                let id = ui.beginBackgroundTaskWithName_expirationHandler(Some(&name), Some(&expiration));
                TASK_ID.store(id, Ordering::SeqCst);
                ui.setIdleTimerDisabled(true); // a locked screen would suspend the export
            }
            // Authorization is requested lazily and does not hold up export startup.
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let auth = RcBlock::new(|_, _| {});
            center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions(5), &auth);
            unsafe { submit_continued_task(app.clone(), &title); }
        }).map_err(err)
    }
    pub fn progress(p: f64) -> R<()> {
        let p = p.clamp(0.0, 1.0);
        if let Ok(slot) = BG_TASK.lock() {
            if let Some(task) = slot.as_ref() {
                unsafe {
                    let progress: objc2::rc::Retained<AnyObject> = msg_send![&*task.0, progress];
                    let _: () = msg_send![&*progress, setCompletedUnitCount: (p * 1000.0) as i64];
                }
            }
        }
        Ok(())
    }
    pub fn end(app: AppHandle, ok: bool, message: String) -> R<()> {
        app.run_on_main_thread(move || unsafe {
            let Some(mtm) = MainThreadMarker::new() else { return; };
            BG_ENDED.store(true, Ordering::SeqCst);
            UIApplication::sharedApplication(mtm).setIdleTimerDisabled(false);
            if let Ok(mut slot) = BG_TASK.lock() {
                if let Some(task) = slot.take() { complete_task(&task.0, ok); }
            }
            let id = TASK_ID.swap(0, Ordering::SeqCst);
            if id != 0 { UIApplication::sharedApplication(mtm).endBackgroundTask(id); }
            if UIApplication::sharedApplication(mtm).applicationState() != objc2_ui_kit::UIApplicationState::Active {
                let center = UNUserNotificationCenter::currentNotificationCenter();
                let content = UNMutableNotificationContent::new();
                content.setTitle(&NSString::from_str(if ok { "ماكتو" } else { "ماكتو" }));
                content.setBody(&NSString::from_str(&message)); content.setSound(Some(&UNNotificationSound::defaultSound()));
                let req = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str("maqto-export"), &content, None);
                let done = RcBlock::new(|_| {}); center.addNotificationRequest_withCompletionHandler(&req, Some(&done));
            }
        }).map_err(err)
    }
}

#[tauri::command]
fn bg_export_begin(app: AppHandle, title: String) -> Result<(), String> {
    #[cfg(target_os = "ios")] { return bg_export_native::begin(app, title); }
    #[cfg(not(target_os = "ios"))] { let _ = (app, title); Ok(()) }
}
#[tauri::command]
fn bg_export_progress(p: f64) -> Result<(), String> {
    #[cfg(target_os = "ios")] { return bg_export_native::progress(p); }
    #[cfg(not(target_os = "ios"))] { let _ = p; Ok(()) }
}
#[tauri::command]
fn bg_export_end(app: AppHandle, ok: bool, message: String) -> Result<(), String> {
    #[cfg(target_os = "ios")] { return bg_export_native::end(app, ok, message); }
    #[cfg(not(target_os = "ios"))] { let _ = (app, ok, message); Ok(()) }
}

// Auto captions on iPhone: Apple's speech recognizer (on the phone when the language supports it), WAV bytes in, words out.
#[tauri::command]
async fn speech_to_text(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    #[cfg(target_os = "ios")]
    {
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no audio".into()) };
        let lang = request.headers().get("lang").and_then(|v| v.to_str().ok()).unwrap_or("ar").to_string();
        let ns = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let path = std::env::temp_dir().join(format!("maqto-stt-{ns}.wav"));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || { let r = ios_stt(&path, &lang); let _ = std::fs::remove_file(&path); r })
            .await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    { let _ = request; Err("iOS only".into()) }
}

#[cfg(target_os = "ios")]
fn ios_stt(path: &std::path::Path, lang: &str) -> Result<String, String> {
    use objc2::AnyThread;
    use objc2_foundation::{NSError, NSLocale, NSOperationQueue, NSString, NSURL};
    use objc2_speech::{SFSpeechRecognitionResult, SFSpeechRecognizer, SFSpeechRecognizerAuthorizationStatus as Auth, SFSpeechURLRecognitionRequest};
    use std::sync::mpsc;
    unsafe {
        let mut st = SFSpeechRecognizer::authorizationStatus();
        if st == Auth::NotDetermined {
            let (tx, rx) = mpsc::channel();
            let blk = block2::RcBlock::new(move |s: Auth| { let _ = tx.send(s); });
            SFSpeechRecognizer::requestAuthorization(&blk);
            st = rx.recv_timeout(std::time::Duration::from_secs(60))
                .map_err(|_| "speech authorization timed out".to_string())?;
        }
        if st != Auth::Authorized { return Err("denied".into()); }
        // prefer a locale the phone can do offline
        let ids: &[&str] = if lang == "en" { &["en-US", "en-GB"] } else { &["ar-EG", "ar-SA", "ar-AE"] };
        let mut pick = None;
        for id in ids {
            let loc = NSLocale::localeWithLocaleIdentifier(&NSString::from_str(id));
            let Some(r) = SFSpeechRecognizer::initWithLocale(SFSpeechRecognizer::alloc(), &loc) else { continue };
            if !r.isAvailable() { continue; }
            let od = r.supportsOnDeviceRecognition();
            if od || pick.is_none() { pick = Some((r, od)); }
            if od { break; }
        }
        let (rec, on_device) = pick.ok_or("unavailable")?;
        rec.setQueue(&NSOperationQueue::new()); // results must not wait on the main thread
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        let req = SFSpeechURLRecognitionRequest::initWithURL(SFSpeechURLRecognitionRequest::alloc(), &url);
        req.setShouldReportPartialResults(false);
        req.setRequiresOnDeviceRecognition(on_device);
        req.setAddsPunctuation(true);
        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        let blk = block2::RcBlock::new(move |res: *mut SFSpeechRecognitionResult, err: *mut NSError| {
            if let Some(res) = res.as_ref() {
                if !res.isFinal() { return; }
                let words: Vec<_> = res.bestTranscription().segments().iter()
                    .map(|g| serde_json::json!({ "w": g.substring().to_string(), "s": g.timestamp(), "e": g.timestamp() + g.duration() })).collect();
                let _ = tx.send(Ok(serde_json::json!({ "words": words, "onDevice": on_device }).to_string()));
            } else if let Some(e) = err.as_ref() {
                let _ = tx.send(Err(e.localizedDescription().to_string()));
            }
        });
        let task = rec.recognitionTaskWithRequest_resultHandler(&req, &blk);
        let out = rx.recv_timeout(std::time::Duration::from_secs(300)).map_err(|_| "timeout".to_string());
        task.cancel();
        out?
    }
}

// Auto captions on iPhone with the desktop's own whisper model (model_download fetches it once):
// 16 kHz mono f32 in, the same JSON whisper-cli writes with -ojf (one word per segment, DTW times) out.
#[tauri::command]
async fn whisper_words(app: AppHandle, request: tauri::ipc::Request<'_>) -> R<String> {
    #[cfg(target_os = "ios")]
    {
        ASR_STOP.store(false, std::sync::atomic::Ordering::Relaxed);
        let tauri::ipc::InvokeBody::Raw(b) = request.body() else { return Err("no audio".into()) };
        // Validate before collecting the f32 vec and loading the ~600 MB model:
        // 16 kHz mono f32, capped at 30 minutes.
        if b.len() % 4 != 0 { return Err("audio must be f32 samples".into()); }
        const MAX_PCM_BYTES: usize = 16_000 * 30 * 60 * 4;
        if b.len() > MAX_PCM_BYTES { return Err("audio longer than 30 minutes".into()); }
        let pcm: Vec<f32> = b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let lang = request.headers().get("lang").and_then(|v| v.to_str().ok()).unwrap_or("ar").to_string();
        tauri::async_runtime::spawn_blocking(move || whisper_run(&app, &pcm, &lang)).await.map_err(err)?
    }
    #[cfg(not(target_os = "ios"))]
    { let _ = (app, request); Err("iOS only".into()) }
}

#[cfg(target_os = "ios")]
fn whisper_run(app: &AppHandle, pcm: &[f32], lang: &str) -> R<String> {
    use whisper_rs::*;
    // a plain function: set_abort_callback_safe casts its closure to the wrong type (whisper-rs 0.16)
    unsafe extern "C" fn stopped(_: *mut std::ffi::c_void) -> bool { ASR_STOP.load(std::sync::atomic::Ordering::Relaxed) }
    // loaded per run, not kept: ~600 MB held while editing video gets the app killed
    let mut cp = WhisperContextParameters::default();
    cp.use_gpu(!cfg!(target_abi = "sim")); // the simulator's Metal can't hold the model; phones run it on the GPU
    cp.dtw_parameters(DtwParameters { mode: DtwMode::ModelPreset { model_preset: DtwModelPreset::LargeV3Turbo }, ..Default::default() });
    let ctx = WhisperContext::new_with_params(model_path(app, "large-v3-turbo-q5_0")?, cp).map_err(err)?;
    let mut st = ctx.create_state().map_err(err)?;
    let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    p.set_language(Some(lang));
    p.set_max_len(1);
    p.set_split_on_word(true);
    p.set_token_timestamps(true);
    p.set_print_progress(false);
    p.set_print_realtime(false);
    p.set_print_special(false);
    p.set_print_timestamps(false);
    p.set_n_threads(std::thread::available_parallelism().map(|n| n.get().clamp(2, 6)).unwrap_or(4) as i32);
    let a = app.clone();
    p.set_progress_callback_safe(move |q: i32| { let _ = a.emit("progress", json!({ "label": "asr", "p": q as f64 / 100.0 })); });
    unsafe { p.set_abort_callback(Some(stopped)); }
    if ASR_STOP.load(std::sync::atomic::Ordering::Relaxed) { return Err("cancelled".into()); }
    let done = st.full(p, pcm);
    if ASR_STOP.load(std::sync::atomic::Ordering::Relaxed) { return Err("cancelled".into()); }
    done.map_err(err)?;
    let mut segs = vec![];
    for i in 0..st.full_n_segments() {
        let Some(s) = st.get_segment(i) else { continue };
        let toks: Vec<Value> = (0..s.n_tokens()).filter_map(|j| s.get_token(j))
            .map(|t| json!({ "text": t.to_str_lossy().map(|x| x.into_owned()).unwrap_or_default(), "t_dtw": t.token_data().t_dtw })).collect();
        segs.push(json!({ "text": s.to_str_lossy().map(|x| x.into_owned()).unwrap_or_default(),
            "offsets": { "from": s.start_timestamp() * 10, "to": s.end_timestamp() * 10 }, "tokens": toks }));
    }
    Ok(json!({ "transcription": segs }).to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(feature = "mas")]
    let context = tauri::generate_context!("tauri.mas.conf.json");
    #[cfg(all(not(feature = "mas"), feature = "dmg"))]
    let context = tauri::generate_context!(capabilities = ["dmg-macos-capability.json"]);
    // Windows Store copy: no updater plugin, so no updater permissions.
    #[cfg(not(any(feature = "mas", feature = "dmg")))]
    let context = tauri::generate_context!();
    let b = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(all(desktop, feature = "dmg"))]
    let b = b.plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_process::init());
    // Menu commands must work in every build (the MAS build has no updater): Quit and Cmd+Q go through here.
    #[cfg(desktop)]
    let b = b
        .on_menu_event(|app, e| match e.id().as_ref() {
            "quit" => { let _ = app.emit("quit-requested", ()); }
            "workspaces" => { let _ = app.emit("menu-workspaces", ()); }
            "shortcuts" => { let _ = app.emit("menu-shortcuts", ()); }
            id @ ("new" | "open" | "save" | "saveAs" | "import" | "export" | "importTimeline" | "exportTimeline") => { let _ = app.emit("menu-file", id.to_string()); }
            _ => {}
        });
    b
        .manage(AppState::default())
        .manage(reframe::Reframe::default())
        .manage(record::Recorder::default())
        .manage(MediaServer::start().expect("media server"))
        .invoke_handler(tauri::generate_handler![
            collect::collect_sizes, collect::collect_run, collect::collect_cancel, collect::relink_search,
            record::record_devices, record::record_start, record::record_stop, record::record_open_privacy,
            reframe::reframe_analyze, reframe::reframe_cancel,
            scenes::scenes_ready, scenes::scenes_download, scenes::scenes_remove, scenes::scenes_detect, scenes::scenes_cancel,
            depth::depth_ready, depth::depth_download, depth::depth_remove, depth::depth_cached, depth::depth_prepare, depth::depth_cancel,
            upscale::upscale_ready, upscale::upscale_download, upscale::upscale_remove, upscale::upscale_cached, upscale::upscale_prepare, upscale::upscale_cancel, upscale::upscale_export,
            migan::migan_ready, migan::migan_download, migan::migan_remove, migan::migan_render, migan::migan_cancel,
            sam2::sam2_ready, sam2::sam2_download, sam2::sam2_remove, sam2::sam2_preview, sam2::sam2_track, sam2::sam2_cancel, sam2::sam2_matte, sam2::sam2_mask_for_frame, sam2::object_brush,
            translation::translation_ready, translation::translation_download, translation::translation_remove,
            translation::translation_run, translation::translation_cancel,
            piper::piper_ready, piper::piper_download, piper::piper_remove, piper::piper_cancel, piper::piper_synthesize,
            voice_clean::voice_clean_ready, voice_clean::voice_clean_download, voice_clean::voice_clean_remove, voice_clean::voice_clean_cancel,
            probe, save_project, save_chapters, save_srt, save_png, save_timeline, read_timeline, open_project, recovery_path, work_begin, work_end, write_frame, export_run, loudness_measure, audio_fx, sync_multicam, speech_regions, stabilize::video_stab, stabilize::cancel_video_stab, mblur::video_mblur, mblur::cancel_video_mblur, proxy_render, write_work, read_lut, lut_library, lut_add, lut_remove, sfx_library, sfx_import, overlay_library,
            cancel, take_open_file, model_ready, model_download, model_remove, transcribe, save_recording, dev_demo, dev_log, media_base, quit_app, splash_show, splash_done, path_exists, gray_frames, picked_file_bytes, make_proxy, cancel_media_proxy, media_proxy_info, media_proxy_size, delete_media_proxies, proxy_cancel, system_fonts, fonts_downloaded, font_fetch, mcp::mcp_reply, rife::rife_ready, rife::rife_download, rife::rife_remove, rife::rife_make, rife::rife_cancel, matte::matte_ready, matte::matte_download, matte::matte_remove, matte::matte_make, matte::matte_cancel, stems::stems_ready, stems::stems_download, stems::stems_remove, stems::stems_make, stems::stems_raw, assistant::assistant_ready, assistant::assistant_ask, assistant::assistant_stop, save_to_photos, bg_export_begin, bg_export_progress, bg_export_end, speech_to_text, apple_sign_in, web_auth, passkey_register, passkey_assert, whisper_words, matte::cut_ready, matte::cut_download, matte::cut_raw, matte::slow_raw, flow::flow_raw, build_flavor, bookmarks::bookmark_add
        ])
        .setup(|app| {
            #[cfg(all(target_os = "macos", feature = "mas"))]
            bookmarks::restore(app.handle());
            // The updater only exists in the dmg/Windows build, so its permissions are granted here
            // instead of in a capability file (the MAS build would reject the unknown permission).
            #[cfg(all(desktop, feature = "dmg"))]
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("updater")
                    .window("main")
                    .permission("updater:default")
                    .permission("process:allow-restart"),
            )?;
            #[cfg(target_os = "macos")]
            app.set_menu(app_menu(app.handle())?)?;
            app.manage(mcp::Bridge::start(app.handle().clone()));
            cache::start(app.handle().clone());
            // the editor UI is drawn at 80%: denser, closer to other desktop editors (all page coordinates scale with it).
            // Desktop only: the phone UI is laid out for its own screen.
            #[cfg(desktop)]
            if let Some(w) = app.get_webview_window("main") { let _ = w.set_zoom(0.8); }
            #[cfg(target_os = "ios")]
            if let Some(w) = app.get_webview_window("main") { let _ = w.with_webview(|wv| configure_ios_page_scroll(wv.inner())); }
            // Windows/Linux pass a double-clicked project as the first argument
            if let Some(a) = std::env::args().nth(1) { offer_file(app.handle(), PathBuf::from(a)); }
            // launch intro runs in its own small window (it calls splash_done when it ends); the editor
            // loads hidden behind it. Fallback in case the intro never reports back.
            let h = app.handle().clone();
            std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(6)); splash_done(h); });
            Ok(())
        })
        .on_page_load(|_webview, _payload| {
            #[cfg(target_os = "ios")]
            if _payload.event() == tauri::webview::PageLoadEvent::Finished && _webview.label() == "main" {
                let _ = _webview.with_webview(|wv| configure_ios_page_scroll(wv.inner()));
            }
        })
        .on_window_event(|w, e| if w.label() == "main" { match e {
            // The page decides: it asks to save unsaved work, then calls quit_app.
            tauri::WindowEvent::CloseRequested { api, .. } => { api.prevent_close(); let _ = w.emit("quit-requested", ()); }
            tauri::WindowEvent::Destroyed => {
                w.state::<reframe::Reframe>().cancel(None);
                cleanup(&w.state::<AppState>(), &w.state::<record::Recorder>());
            }
            _ => {}
        } })
        .build(context)
        .expect("error while building Maqto")
        .run(|app, e| {
            // macOS hands double-clicked files over as an event
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &e {
                for u in urls { if let Ok(p) = u.to_file_path() { offer_file(app, p); } }
            }
            // Cmd+Q / app menu Quit: same question first. quit_app exits with a code, so it passes.
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = e {
                api.prevent_exit();
                let _ = app.emit("quit-requested", ());
            }
        });
}

/* ---------- rename: data saved under the old identifier (app.kadr.editor) moves to app.maqto.editor ---------- */
pub fn migrate_old_id() {
    // dev builds run next to the installed app, which still uses the old folders: leave them alone
    if cfg!(debug_assertions) && std::env::var_os("MAQTO_MIGRATE").is_none() { return; }
    for base in id_bases() {
        let new = base.join("app.maqto.editor");
        migrate_dir(&base.join("app.kadr.editor"), &new);
        let (o, n) = (new.join("autosave.kadr"), new.join("autosave.maqto"));
        if o.exists() && !n.exists() { let _ = std::fs::rename(o, n); }
    }
    // Windows: the update installs maqto.exe and leaves the old kadr.exe beside it
    #[cfg(target_os = "windows")]
    if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf())) { let _ = std::fs::remove_file(d.join("kadr.exe")); }
}
/// Folders that hold one sub-folder per app identifier (app data, web storage, caches).
fn id_bases() -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;
    #[cfg(target_os = "macos")]
    {
        let Some(h) = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from) else { return vec![] };
        vec![h.join("Library/Application Support"), h.join("Library/WebKit"), h.join("Library/Caches")]
    }
    #[cfg(target_os = "windows")]
    { ["APPDATA", "LOCALAPPDATA"].iter().filter_map(|k| std::env::var_os(k)).filter(|v| !v.is_empty()).map(PathBuf::from).collect() }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { vec![] }
}
/// Moves `old` to `new`. When `new` already exists, moves only the entries it lacks; never overwrites.
fn migrate_dir(old: &std::path::Path, new: &std::path::Path) {
    if !old.is_dir() { return; }
    if !new.exists() && std::fs::rename(old, new).is_ok() { return; }
    if std::fs::create_dir_all(new).is_err() { return; }
    let Ok(rd) = std::fs::read_dir(old) else { return };
    for e in rd.flatten() {
        let to = new.join(e.file_name());
        if !to.exists() { let _ = std::fs::rename(e.path(), to); }
    }
}
#[cfg(test)]
mod tone_map_tests {
    use super::tone_map_ok;
    #[test]
    fn accepts_exactly_graph_js_values() {
        assert!(tone_map_ok(""));
        let tags = [":tin=bt2020-10", ":pin=bt2020", ":min=bt2020nc"];
        for mask in 0..8 {
            let input: String = tags.iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, t)| *t).collect();
            for curve in ["mobius:peak=1", "hable"] {
                let s = format!("zscale=t=linear:npl=100{input},format=gbrpf32le,zscale=p=bt709,tonemap=tonemap={curve}:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p");
                assert!(tone_map_ok(&s), "{s}");
            }
        }
    }
    #[test]
    fn rejects_anything_else() {
        let good = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
        for bad in [
            "format=yuv420p",
            "zscale=t=linear:npl=100,format=gbrpf32le",
            "zscale=t=linear:npl=100:min=bt2020nc:pin=bt2020,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p",
            "zscale=t=linear:npl=100:pin=bt2020:pin=bt2020,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p",
        ] { assert!(!tone_map_ok(bad), "{bad}"); }
        assert!(!tone_map_ok(&format!("{good},drawtext=text=hi")));
        assert!(!tone_map_ok(&format!("{good} ")));
        assert!(!tone_map_ok(&good.replace("hable", "reinhard:contrast=10")));
    }
}

#[cfg(test)]
mod migrate_tests {
    use super::migrate_dir;
    #[test]
    fn moves_whole_folder_or_missing_entries() {
        let root = std::env::temp_dir().join(format!("maqto-mig-{}", std::process::id()));
        let (old, new) = (root.join("old"), root.join("new"));
        std::fs::create_dir_all(old.join("luts")).unwrap();
        std::fs::write(old.join("a.txt"), "old").unwrap();
        migrate_dir(&old, &new);
        assert!(!old.exists() && new.join("luts").is_dir() && std::fs::read_to_string(new.join("a.txt")).unwrap() == "old");
        // both exist: only what new lacks moves over, nothing is overwritten
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("a.txt"), "older").unwrap();
        std::fs::write(old.join("b.txt"), "b").unwrap();
        migrate_dir(&old, &new);
        assert_eq!(std::fs::read_to_string(new.join("a.txt")).unwrap(), "old");
        assert_eq!(std::fs::read_to_string(new.join("b.txt")).unwrap(), "b");
        let _ = std::fs::remove_dir_all(&root);
    }
    #[test]
    fn write_atomic_replaces_and_leaves_no_temp() {
        let dir = std::env::temp_dir().join(format!("maqto-atomic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir); std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("p.maqto");
        std::fs::write(&f, "old project, longer than the new one").unwrap();
        super::write_atomic(&f, b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "new");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "temp file left behind");
        // a folder we cannot create files in (like the App Store sandbox) still saves in place
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
            let r = super::write_atomic(&f, b"sandboxed");
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
            r.unwrap();
            assert_eq!(std::fs::read_to_string(&f).unwrap(), "sandboxed");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
