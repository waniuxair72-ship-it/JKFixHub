// ==========================================
// #AUTHENTICATION_MODULE
// ==========================================
// Firebase Authentication foundation & application identity boundary.
//
// CRITICAL SECURITY PRINCIPLES:
// 1. Firebase Authentication identifies the user (uid, email, emailVerified).
// 2. Firebase Authentication alone does NOT establish application authorization.
// 3. Application roles (Customer, Worker, Admin) are enforced in-memory in Step 16
//    and will be authoritatively enforced via Firestore Security Rules in Step 17.
// 4. Passwords and authentication tokens are NEVER logged, printed, or persisted.
// 5. Admin remains completely invisible in normal customer/worker registration & login.

import { closeModal, openModal } from "./modals.js";
import { openWorkerDashboard, openProfileEditor, stopWorkerDashboardSubscription } from "./worker-dashboard.js";
import { normalizeStartingRateFields, validateStartingRate } from "./worker-share.js";
import { openCustomerRequests } from "./customer-requests.js";
import { updateRoleBasedHome } from "./smart-home.js";
import {
  clearRequestState,
  clearCurrentUser,
  getCurrentUser,
  getUserRole,
  getWorkerById,
  getReviewsForWorker,
  calculateWorkerRating,
  isAuthenticated,
  resetDemoChatState,
  setCurrentUser,
  getAuthStatus,
  setAuthStatus,
  AUTH_STATUS,
  saveApplicationProfile,
  getApplicationProfile,
  canAccessAdmin
} from "./store.js";
import {
  isSupportedRole,
  recordSecurityEvent,
  setTextContent,
  validateEmail,
  validatePersonName,
  validatePassword,
  validatePhone,
  mapFirebaseAuthError,
  getSafeErrorMessage,
  validateService,
  setButtonLoading,
  normalizePhoneNumber
} from "./security.js";
import {
  initializeFirebaseClient,
  getFirebaseAuthMethods,
  getFirebaseAuth,
  isFirebaseConfigured,
  initializeFirestoreClient,
  getFirestoreMethods
} from "./firebase-config.js";
import { stopRequestSuccessSubscription } from "./request.js";
import { stopCustomerDetailsSubscription } from "./customer-requests.js";
import { clearSessionScopedCaches } from "./firestore-service.js";
import { closeChat } from "./chat.js";
import {
  loadPlatformConfig,
  getCachedPlatformConfig,
  isDistrictCurrentlyEnabled,
  isServiceCurrentlyEnabled,
  getAllConfiguredServices
} from "./platform-config.js";
import {
  isCustomerOfficiallyVerified,
  isWorkerOfficiallyVerified,
  normalizeCustomerVerification,
  normalizeWorkerVerification
} from "./membership-schema.js";
import {
  clearCachedBadgeStatus,
  createVerifiedCustomerBadge,
  createVerifiedWorkerBadge
} from "./badges.js";

const ALLOWED_DISTRICTS = Object.freeze([
  "Shopian",
  "Anantnag",
  "Bandipora",
  "Baramulla",
  "Budgam",
  "Doda",
  "Ganderbal",
  "Jammu",
  "Kathua",
  "Kishtwar",
  "Kulgam",
  "Kupwara",
  "Poonch",
  "Pulwama",
  "Rajouri",
  "Ramban",
  "Reasi",
  "Samba",
  "Srinagar",
  "Udhampur"
]);

let initialized = false;
let activeAuthTab = "signin";
let pendingRegistrationUid = null;
let pendingRegistrationEmail = null;
let customerVerificationDismissed = false;
let isSigningIn = false;

let isAuthInitialized = false;
let authReadyResolver = null;
const authReadyPromise = new Promise((resolve) => {
  authReadyResolver = resolve;
});

export function isAuthReady() {
  return isAuthInitialized;
}

export function whenAuthReady() {
  if (isAuthInitialized) {
    return Promise.resolve(getCurrentUser());
  }
  return authReadyPromise;
}

export function resolveAuthReady(user) {
  if (!isAuthInitialized) {
    isAuthInitialized = true;
    if (typeof authReadyResolver === "function") {
      authReadyResolver(user !== undefined ? user : getCurrentUser());
    }
  }
}

export function getPersistedSessionRole() {
  try {
    if (typeof sessionStorage !== "undefined") {
      return sessionStorage.getItem("jkfixhub_last_auth_role") || null;
    }
  } catch (_) {}
  return null;
}

export function persistSessionUser(user) {
  try {
    if (typeof sessionStorage !== "undefined" && user) {
      sessionStorage.setItem("jkfixhub_last_auth_role", user.role);
      sessionStorage.setItem("jkfixhub_last_auth_uid", user.id || user.uid || user.firebaseUid || "");
    }
  } catch (_) {}
}

export function clearPersistedSession() {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem("jkfixhub_last_auth_role");
      sessionStorage.removeItem("jkfixhub_last_auth_uid");
      sessionStorage.removeItem("jk_dismiss_verification_customer");
    }
  } catch (_) {}
}

export function isSigningInActive() {
  return isSigningIn;
}

export function setIsSigningInForTesting(val) {
  isSigningIn = Boolean(val);
}

try {
  if (typeof sessionStorage !== "undefined" && sessionStorage.getItem("jk_dismiss_verification_customer") === "true") {
    customerVerificationDismissed = true;
  }
} catch (_) {}

export function dismissCustomerVerificationReminder() {
  customerVerificationDismissed = true;
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem("jk_dismiss_verification_customer", "true");
    }
  } catch (_) {}
  const notice = document.getElementById("authEmailVerificationNotice");
  if (notice) notice.hidden = true;
}

/**
 * Returns the UID currently undergoing registration/recovery, if any.
 */
export function getPendingRegistrationUid() {
  return pendingRegistrationUid;
}

/**
 * Test helper to simulate pending registration UID.
 */
export function setPendingRegistrationUidForTesting(uid) {
  pendingRegistrationUid = uid;
}

/**
 * Returns the email currently undergoing registration/recovery, if any.
 */
export function getPendingRegistrationEmail() {
  return pendingRegistrationEmail;
}

/**
 * Test helper to simulate pending registration email.
 */
export function setPendingRegistrationEmailForTesting(email) {
  pendingRegistrationEmail = email;
}

/**
 * Returns allowed Jammu & Kashmir districts for worker registration.
 */
export function getAllowedDistricts() {
  return [...ALLOWED_DISTRICTS];
}

/**
 * Sets feedback message in auth modal.
 */
function setAuthFeedback(message, isError = true) {
  if (typeof document === "undefined") return;
  const errorEl = document.getElementById("authFeedback");
  const successEl = document.getElementById("authSuccessFeedback");

  if (isError) {
    if (errorEl) {
      setTextContent(errorEl, message);
      errorEl.hidden = !message;
    }
    if (successEl) successEl.hidden = true;
  } else {
    if (successEl) {
      setTextContent(successEl, message);
      successEl.hidden = !message;
    }
    if (errorEl) errorEl.hidden = true;
  }
}

/**
 * Clears all error spans in auth forms.
 */
function clearAuthFieldErrors() {
  if (typeof document === "undefined") return;
  setAuthFeedback("");
  const errorSpans = document.querySelectorAll(".auth-modal .request-error");
  errorSpans.forEach((span) => {
    setTextContent(span, "");
    span.hidden = true;
  });
}

/**
 * Displays error on a specific form field.
 */
function setFieldError(fieldId, errorId, message) {
  if (typeof document === "undefined") return;
  const errorEl = document.getElementById(errorId);
  if (errorEl) {
    setTextContent(errorEl, message);
    errorEl.hidden = !message;
  }
}

export function getActiveAuthTab() {
  return activeAuthTab;
}

/**
 * Synchronizes browser URL hash with active auth tab without page jumping.
 */
function syncAuthHash(tab) {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  try {
    const currentHash = window.location.hash || "";
    let targetHash = "";
    if (tab === "signin") targetHash = "#signin";
    else if (tab === "customer-register") targetHash = "#register";
    else if (tab === "worker-register") targetHash = "#worker-register";
    else if (tab === "account") targetHash = "#account";
    else if (tab === "password-reset" || tab === "forgot-password") targetHash = "#forgot-password";

    if (targetHash && currentHash !== targetHash) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${targetHash}`);
    }
  } catch (_) {}
}

/**
 * Removes auth-related hash from the URL when modal closes.
 */
export function clearAuthHash() {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  try {
    const hash = (window.location.hash || "").toLowerCase();
    const authHashes = [
      "#signin",
      "#login",
      "#register",
      "#customer-register",
      "#signup",
      "#worker-register",
      "#join",
      "#account",
      "#forgot-password",
      "#password-reset",
      "#reset-password",
      "#worker-dashboard",
      "#dashboard",
      "#requests",
      "#my-requests"
    ];
    if (authHashes.includes(hash)) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  } catch (_) {}
}

function redirectToAdminPortal() {
  if (typeof window === "undefined") return;
  const search = window.location.search || "";
  window.location.assign(`admin.html${search}`);
}

/**
 * Handles direct hash routing on page load or hashchange events.
 * Uses whenAuthReady() to prevent race conditions and preserve user destination.
 */
export async function handleAuthHashNavigation() {
  if (typeof window === "undefined") return;
  const hash = (window.location.hash || "").toLowerCase();
  if (!hash) return;

  if (hash === "#signin" || hash === "#login") {
    showSignIn();
    openModal("authModal");
  } else if (hash === "#register" || hash === "#customer-register" || hash === "#signup") {
    showCustomerRegister();
    openModal("authModal");
  } else if (hash === "#worker-register" || hash === "#join") {
    showWorkerRegister();
    openModal("authModal");
  } else if (hash === "#forgot-password" || hash === "#password-reset" || hash === "#reset-password") {
    showPasswordReset();
    openModal("authModal");
  } else if (hash === "#account") {
    await whenAuthReady();
    if (isAuthenticated()) {
      showAccountView();
    } else {
      showSignIn();
    }
    openModal("authModal");
  } else if (hash === "#worker-dashboard" || hash === "#dashboard") {
    await whenAuthReady();
    const role = getUserRole();
    if (role === "worker") {
      closeModal("customerRequestsModal");
      closeModal("customerRequestDetailsModal");
      openModal("authModal");
      openWorkerDashboard();
    } else if (role === "customer") {
      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "customer");
      window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#requests`);
      const modal = document.querySelector("#authModal .modal");
      if (modal?.classList.contains("worker-dashboard-open")) {
        modal.classList.remove("worker-dashboard-open");
      }
      closeModal("authModal");
      await openCustomerRequests();
    } else {
      showSignIn();
      openModal("authModal");
    }
  } else if (hash === "#requests" || hash === "#my-requests") {
    await whenAuthReady();
    const role = getUserRole();
    if (role === "customer") {
      closeModal("authModal");
      await openCustomerRequests();
    } else if (role === "worker") {
      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "worker");
      window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#worker-dashboard`);
      closeModal("customerRequestsModal");
      closeModal("customerRequestDetailsModal");
      openModal("authModal");
      openWorkerDashboard();
    } else {
      showSignIn();
      openModal("authModal");
    }
  } else if (hash === "#admin" || hash === "#admin-dashboard") {
    await whenAuthReady();
    if (canAccessAdmin()) {
      closeModal("authModal");
      redirectToAdminPortal();
    } else {
      showSignIn();
      openModal("authModal");
    }
  }
}

/**
 * View controllers for auth modal navigation.
 */
export function showAuthEntry() {
  activeAuthTab = "entry";
  if (typeof document === "undefined") return;
  clearAuthFieldErrors();
  syncAuthHash("entry");

  const entryView = document.getElementById("authEntryView");
  const signInPanel = document.getElementById("authSignInPanel");
  const custPanel = document.getElementById("authCustomerRegisterPanel");
  const wrkPanel = document.getElementById("authWorkerRegisterPanel");
  const rolePanel = document.getElementById("authRoleSelection");
  const resetPanel = document.getElementById("authPasswordResetPanel");

  if (entryView) entryView.hidden = false;
  if (signInPanel) signInPanel.hidden = true;
  if (custPanel) custPanel.hidden = true;
  if (wrkPanel) wrkPanel.hidden = true;
  if (rolePanel) rolePanel.hidden = true;
  if (resetPanel) resetPanel.hidden = true;
}

export function showSignIn() {
  activeAuthTab = "signin";
  if (typeof document === "undefined") return;
  clearAuthFieldErrors();
  syncAuthHash("signin");

  const entryView = document.getElementById("authEntryView");
  const signInPanel = document.getElementById("authSignInPanel");
  const custPanel = document.getElementById("authCustomerRegisterPanel");
  const wrkPanel = document.getElementById("authWorkerRegisterPanel");
  const rolePanel = document.getElementById("authRoleSelection");
  const resetPanel = document.getElementById("authPasswordResetPanel");

  if (entryView) entryView.hidden = true;
  if (signInPanel) {
    signInPanel.hidden = false;
    document.getElementById("authSignInEmail")?.focus();
  }
  if (custPanel) custPanel.hidden = true;
  if (wrkPanel) wrkPanel.hidden = true;
  if (rolePanel) rolePanel.hidden = true;
  if (resetPanel) resetPanel.hidden = true;
}

export function showCustomerRegister() {
  activeAuthTab = "customer-register";
  if (typeof document === "undefined") return;
  clearAuthFieldErrors();
  syncAuthHash("customer-register");

  const entryView = document.getElementById("authEntryView");
  const signInPanel = document.getElementById("authSignInPanel");
  const custPanel = document.getElementById("authCustomerRegisterPanel");
  const wrkPanel = document.getElementById("authWorkerRegisterPanel");
  const rolePanel = document.getElementById("authRoleSelection");
  const resetPanel = document.getElementById("authPasswordResetPanel");

  if (entryView) entryView.hidden = true;
  if (signInPanel) signInPanel.hidden = true;
  if (custPanel) {
    custPanel.hidden = false;
    const phoneContainer = document.getElementById("authCustomerPhoneContainer");
    if (phoneContainer) phoneContainer.hidden = true;
    const phoneToggleBtn = document.getElementById("authCustomerTogglePhoneBtn");
    if (phoneToggleBtn) phoneToggleBtn.hidden = false;
    const phoneInput = document.getElementById("authCustomerPhone");
    if (phoneInput) phoneInput.value = "";
    const submitBtn = document.getElementById("authCustomerRegisterSubmit");
    const cfg = getCachedPlatformConfig();
    if (cfg.customerRegistrationEnabled === false) {
      setAuthFeedback("New customer registrations are currently paused by platform administration. Please check back later.", true);
      if (submitBtn) submitBtn.disabled = true;
    } else if (submitBtn) {
      submitBtn.disabled = false;
    }
    loadPlatformConfig().then((liveCfg) => {
      if (activeAuthTab !== "customer-register") return;
      if (liveCfg.customerRegistrationEnabled === false) {
        setAuthFeedback("New customer registrations are currently paused by platform administration. Please check back later.", true);
        if (submitBtn) submitBtn.disabled = true;
      } else if (submitBtn) {
        submitBtn.disabled = false;
      }
    }).catch(() => {});
    document.getElementById("authCustomerName")?.focus();
  }
  if (wrkPanel) wrkPanel.hidden = true;
  if (rolePanel) rolePanel.hidden = true;
  if (resetPanel) resetPanel.hidden = true;
}

export function showWorkerRegister() {
  activeAuthTab = "worker-register";
  if (typeof document === "undefined") return;
  clearAuthFieldErrors();
  syncAuthHash("worker-register");

  const entryView = document.getElementById("authEntryView");
  const signInPanel = document.getElementById("authSignInPanel");
  const custPanel = document.getElementById("authCustomerRegisterPanel");
  const wrkPanel = document.getElementById("authWorkerRegisterPanel");
  const rolePanel = document.getElementById("authRoleSelection");
  const resetPanel = document.getElementById("authPasswordResetPanel");

  if (entryView) entryView.hidden = true;
  if (signInPanel) signInPanel.hidden = true;
  if (custPanel) custPanel.hidden = true;
  if (wrkPanel) {
    wrkPanel.hidden = false;
    const submitBtn = document.getElementById("authWorkerRegisterSubmit");
    const cfg = getCachedPlatformConfig();
    if (cfg.workerRegistrationEnabled === false) {
      setAuthFeedback("New worker registrations are currently paused by platform administration. Please check back later.", true);
      if (submitBtn) submitBtn.disabled = true;
    } else if (submitBtn) {
      submitBtn.disabled = false;
    }
    loadPlatformConfig().then((liveCfg) => {
      if (activeAuthTab !== "worker-register") return;
      if (liveCfg.workerRegistrationEnabled === false) {
        setAuthFeedback("New worker registrations are currently paused by platform administration. Please check back later.", true);
        if (submitBtn) submitBtn.disabled = true;
      } else if (submitBtn) {
        submitBtn.disabled = false;
      }
    }).catch(() => {});
    const rateWrap = document.getElementById("authWorkerStartingRateAmountWrap");
    const rateSelect = document.getElementById("authWorkerStartingRateType");
    if (rateSelect && rateWrap) {
      rateWrap.hidden = !["visit_fee", "starting_at"].includes(rateSelect.value);
    }
    document.getElementById("authWorkerName")?.focus();
  }
  if (rolePanel) rolePanel.hidden = true;
  if (resetPanel) resetPanel.hidden = true;
}

export function showPasswordReset(prefillEmail = "") {
  activeAuthTab = "password-reset";
  if (typeof document === "undefined") return;
  clearAuthFieldErrors();
  syncAuthHash("password-reset");

  const entryView = document.getElementById("authEntryView");
  const signInPanel = document.getElementById("authSignInPanel");
  const custPanel = document.getElementById("authCustomerRegisterPanel");
  const wrkPanel = document.getElementById("authWorkerRegisterPanel");
  const rolePanel = document.getElementById("authRoleSelection");
  const resetPanel = document.getElementById("authPasswordResetPanel");

  if (entryView) entryView.hidden = true;
  if (signInPanel) signInPanel.hidden = true;
  if (custPanel) custPanel.hidden = true;
  if (wrkPanel) wrkPanel.hidden = true;
  if (rolePanel) rolePanel.hidden = true;
  if (resetPanel) {
    resetPanel.hidden = false;
    const emailInput = document.getElementById("authPasswordResetEmail");
    if (emailInput) {
      if (prefillEmail) {
        emailInput.value = prefillEmail;
      } else {
        const signInEmail = document.getElementById("authSignInEmail")?.value?.trim();
        if (signInEmail && !emailInput.value) {
          emailInput.value = signInEmail;
        }
      }
      emailInput.focus();
    }
  }
}

/**
 * Switches between auth tabs/views.
 */
export function switchAuthTab(tabName) {
  if (tabName === "entry") return showAuthEntry();
  if (tabName === "signin") return showSignIn();
  if (tabName === "customer-register") return showCustomerRegister();
  if (tabName === "worker-register") return showWorkerRegister();
  if (tabName === "password-reset" || tabName === "forgot-password") return showPasswordReset();
  if (tabName === "demo-roles") {
    activeAuthTab = "demo-roles";
    const entryView = document.getElementById("authEntryView");
    const signInPanel = document.getElementById("authSignInPanel");
    const custPanel = document.getElementById("authCustomerRegisterPanel");
    const wrkPanel = document.getElementById("authWorkerRegisterPanel");
    const rolePanel = document.getElementById("authRoleSelection");
    const resetPanel = document.getElementById("authPasswordResetPanel");
    if (entryView) entryView.hidden = true;
    if (signInPanel) signInPanel.hidden = true;
    if (custPanel) custPanel.hidden = true;
    if (wrkPanel) wrkPanel.hidden = true;
    if (rolePanel) rolePanel.hidden = false;
    if (resetPanel) resetPanel.hidden = true;
    return;
  }
  showAuthEntry();
}

/**
 * Customer registration handler.
 * Accepts { name, email, phone, district, password, confirmPassword }.
 * Email is required; Phone is optional (validated to 10 Indian digits if provided).
 */
export async function registerCustomer({ name, identifier, email, phone, district, password, confirmPassword }) {
  clearAuthFieldErrors();

  const platformConfig = await loadPlatformConfig({ forceRefresh: true });
  if (platformConfig.customerRegistrationEnabled === false) {
    const errorMsg = "New customer registrations are currently paused by platform administration. Please check back later.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const isNameValid = validatePersonName(name);
  if (!isNameValid) {
    setFieldError("authCustomerName", "authCustomerNameError", getSafeErrorMessage("invalidName"));
    return { success: false, error: getSafeErrorMessage("invalidName") };
  }

  const resolvedEmail = (email || identifier || "").trim();
  const isEmailValid = validateEmail(resolvedEmail);
  if (!isEmailValid) {
    setFieldError("authCustomerEmail", "authCustomerEmailError", getSafeErrorMessage("invalidEmail"));
    return { success: false, error: getSafeErrorMessage("invalidEmail") };
  }

  let registeredPhone = null;
  const rawPhone = (typeof phone === "string" ? phone : "").trim();
  if (rawPhone) {
    const normalizedPhone = normalizePhoneNumber(rawPhone);
    if (!normalizedPhone) {
      setFieldError("authCustomerPhone", "authCustomerPhoneError", "Please enter a valid 10-digit mobile number.");
      return { success: false, error: "Please enter a valid 10-digit mobile number." };
    }
    registeredPhone = normalizedPhone;
  }

  if (!district || !ALLOWED_DISTRICTS.includes(district)) {
    setFieldError("authCustomerDistrict", "authCustomerDistrictError", getSafeErrorMessage("invalidDistrict"));
    return { success: false, error: getSafeErrorMessage("invalidDistrict") };
  }
  if (!isDistrictCurrentlyEnabled(district, platformConfig)) {
    const errMsg = `${district} is currently unavailable for new registrations. Please select an active district.`;
    setFieldError("authCustomerDistrict", "authCustomerDistrictError", errMsg);
    return { success: false, error: errMsg };
  }

  const passCheck = validatePassword(password, confirmPassword, { minLength: 6, maxLength: 20 });
  if (!passCheck.isValid) {
    const errorMsg = getSafeErrorMessage(passCheck.errorKey);
    setFieldError("authCustomerPassword", "authCustomerPasswordError", errorMsg);
    if (passCheck.errorKey === "passwordsDoNotMatch") {
      setFieldError("authCustomerConfirmPassword", "authCustomerConfirmPasswordError", errorMsg);
    }
    return { success: false, error: errorMsg };
  }

  const normalizedEmail = resolvedEmail.toLowerCase();
  recordSecurityEvent("REGISTER_ATTEMPT", "customer");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please check your internet connection and try again.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const submitBtn = typeof document !== "undefined" ? document.getElementById("authCustomerRegisterSubmit") : null;
  const restoreBtn = setButtonLoading(submitBtn, "Creating account...");
  setAuthFeedback("Creating your account...", false);

  try {
    const firebaseReady = isFirebaseConfigured();
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && firebaseReady) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }

    if (firebaseReady && methods && auth) {
      let createdUser = null;
      let isRecoveredAccount = false;
      pendingRegistrationEmail = normalizedEmail;

      try {
        setAuthStatus(AUTH_STATUS.LOADING);
        try {
          const userCredential = await methods.createUserWithEmailAndPassword(auth, normalizedEmail, password);
          createdUser = userCredential.user;
        } catch (authErr) {
          if (authErr?.code === "auth/email-already-in-use" && typeof methods.signInWithEmailAndPassword === "function") {
            try {
              const recoveryCredential = await methods.signInWithEmailAndPassword(auth, normalizedEmail, password);
              const candidateUser = recoveryCredential.user;
              const { db } = await initializeFirestoreClient();
              const firestoreMethods = await getFirestoreMethods();
              if (db && firestoreMethods && typeof firestoreMethods.getDoc === "function") {
                const existingDoc = await firestoreMethods.getDoc(firestoreMethods.doc(db, "users", candidateUser.uid));
                if (!existingDoc.exists()) {
                  // Orphaned Auth user without Firestore profile: recover and complete profile setup
                  createdUser = candidateUser;
                  isRecoveredAccount = true;
                } else {
                  if (typeof methods.signOut === "function") {
                    try { await methods.signOut(auth); } catch (_) {}
                  }
                  throw authErr;
                }
              } else {
                throw authErr;
              }
            } catch (recoveryErr) {
              throw authErr;
            }
          } else {
            throw authErr;
          }
        }

        pendingRegistrationUid = createdUser.uid;
        restoreBtn.updateText("Setting up profile...");
        setAuthFeedback("Setting up your customer profile...", false);
        const createdAt = new Date().toISOString();

        // Required profile creation in Firestore /users/{uid} FIRST before non-blocking calls
        const { db } = await initializeFirestoreClient();
        const firestoreMethods = await getFirestoreMethods();
        if (!db || !firestoreMethods || typeof firestoreMethods.setDoc !== "function") {
          throw new Error("DATABASE_UNAVAILABLE: Firestore database client not available.");
        }

        const userDocRef = firestoreMethods.doc(db, "users", createdUser.uid);
        await firestoreMethods.setDoc(userDocRef, {
          uid: createdUser.uid,
          name,
          email: normalizedEmail,
          phone: registeredPhone,
          district,
          role: "customer",
          emailVerified: Boolean(createdUser.emailVerified),
          createdAt
        });

        saveApplicationProfile(createdUser.uid, {
          role: "customer",
          name,
          email: normalizedEmail,
          phone: registeredPhone,
          district,
          emailVerified: Boolean(createdUser.emailVerified),
          isVerified: false,
          authProvider: "firebase",
          createdAt
        });

        setCurrentUser({
          id: createdUser.uid,
          firebaseUid: createdUser.uid,
          role: "customer",
          name,
          email: normalizedEmail,
          phone: registeredPhone,
          district,
          emailVerified: Boolean(createdUser.emailVerified),
          isVerified: false,
          authProvider: "firebase",
          createdAt
        });

        // Non-blocking metadata and verification operations after database record is secured
        if (!isRecoveredAccount || !createdUser.displayName) {
          if (typeof methods.updateProfile === "function") {
            try {
              await methods.updateProfile(createdUser, { displayName: name });
            } catch {
              // Non-blocking metadata update
            }
          }
        }

        let verificationEmailSent = Boolean(createdUser.emailVerified);
        if (!createdUser.emailVerified && typeof methods.sendEmailVerification === "function") {
          try {
            await methods.sendEmailVerification(createdUser);
            verificationEmailSent = true;
            recordSecurityEvent("EMAIL_VERIFICATION_SENT", "customer");
          } catch (verificationErr) {
            recordSecurityEvent("EMAIL_VERIFICATION_FAILED", "customer");
            console.warn("[JKFixHub Auth] Customer email verification dispatch notice:", verificationErr?.message || verificationErr);
          }
        }

        customerVerificationDismissed = false;
        recordSecurityEvent("REGISTER_SUCCESS", "customer");
        updateAccountControls();
        showAccountView();
        const customerSignupFeedback = createdUser.emailVerified
          ? "Account created successfully! Welcome to JK FixHub."
          : verificationEmailSent
            ? "Account created! A verification link has been sent to your email. Please verify your email before submitting service requests."
            : "Account created! Click \"Resend Verification Email\" below to verify your email before submitting service requests.";
        setAccountFeedback(customerSignupFeedback, false);
        setAuthFeedback(customerSignupFeedback, false);
        return { success: true, recovered: isRecoveredAccount, verificationEmailSent };
      } catch (error) {
        recordSecurityEvent("FIREBASE_AUTH_ERROR");
        setAuthStatus(AUTH_STATUS.ERROR, error?.code || "auth-error");

        if (createdUser) {
          console.warn("[JKFixHub Auth] Customer registration profile creation failed:", error?.message || error);
          const isPermDenied = /permission[- ]denied/i.test(String(error?.code || error?.message || ""));
          let rolledBack = false;
          if (!isRecoveredAccount && isPermDenied) {
            try {
              if (typeof methods.deleteUser === "function") {
                await methods.deleteUser(createdUser);
                rolledBack = true;
              } else if (typeof createdUser.delete === "function") {
                await createdUser.delete();
                rolledBack = true;
              }
            } catch (rollbackErr) {
              console.warn("[JKFixHub Auth] Auth rollback notice:", rollbackErr?.message || rollbackErr);
            }
          }
          clearCurrentUser();
          if (!rolledBack && typeof methods.signOut === "function") {
            try {
              await methods.signOut(auth);
            } catch (_) {}
          }
          updateAccountControls();
          const safeMessage = isPermDenied
            ? "Customer registration is currently paused or unavailable. No active account was created."
            : "Your account was created, but setting up your profile encountered an error. Please try signing in or contact support.";
          setAuthFeedback(safeMessage, true);
          return { success: false, error: safeMessage, partialFailure: !rolledBack, rolledBack };
        }

        const safeMessage = mapFirebaseAuthError(error);
        setAuthFeedback(safeMessage, true);
        return { success: false, error: safeMessage };
      } finally {
        if (pendingRegistrationUid === createdUser?.uid) {
          pendingRegistrationUid = null;
        }
        if (pendingRegistrationEmail === normalizedEmail) {
          pendingRegistrationEmail = null;
        }
      }
    }

    // Session Fallback
    const createdAt = new Date().toISOString();
    const demoUid = `cust-${Date.now().toString(36)}`;
    saveApplicationProfile(demoUid, {
      role: "customer",
      name,
      email: normalizedEmail,
      phone: registeredPhone,
      district,
      emailVerified: false,
      isVerified: false,
      authProvider: "demo",
      createdAt
    });

    setCurrentUser({
      id: demoUid,
      firebaseUid: null,
      role: "customer",
      name,
      email: normalizedEmail,
      phone: registeredPhone,
      district,
      emailVerified: false,
      isVerified: false,
      authProvider: "demo",
      createdAt
    });

    recordSecurityEvent("REGISTER_SUCCESS", "customer");
    updateAccountControls();
    showAccountView();
    setAuthFeedback("Account created in session mode.", false);
    return { success: true };
  } finally {
    restoreBtn();
  }
}

/**
 * Registers a new Worker using full professional attributes:
 * name, email, phone, district, service, experience, availability, password, confirmPassword.
 * Crucial: newly registered worker starts with isVerified: false (Pending Verification).
 */
export async function registerWorker({
  name,
  email,
  phone,
  district,
  service,
  experience,
  availability,
  startingRateType = "none",
  startingRateAmount = null,
  password,
  confirmPassword
}) {
  clearAuthFieldErrors();

  const platformConfig = await loadPlatformConfig({ forceRefresh: true });
  if (platformConfig.workerRegistrationEnabled === false) {
    const errorMsg = "New worker registrations are currently paused by platform administration. Please check back later.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const isNameValid = validatePersonName(name);
  if (!isNameValid) {
    setFieldError("authWorkerName", "authWorkerNameError", getSafeErrorMessage("invalidName"));
    return { success: false, error: getSafeErrorMessage("invalidName") };
  }

  const isEmailValid = validateEmail(email);
  if (!isEmailValid) {
    setFieldError("authWorkerEmail", "authWorkerEmailError", getSafeErrorMessage("invalidEmail"));
    return { success: false, error: getSafeErrorMessage("invalidEmail") };
  }

  const isPhoneValid = validatePhone(phone);
  if (!isPhoneValid) {
    setFieldError("authWorkerPhone", "authWorkerPhoneError", getSafeErrorMessage("invalidPhone"));
    return { success: false, error: getSafeErrorMessage("invalidPhone") };
  }

  if (!district || !ALLOWED_DISTRICTS.includes(district)) {
    setFieldError("authWorkerDistrict", "authWorkerDistrictError", getSafeErrorMessage("invalidDistrict"));
    return { success: false, error: getSafeErrorMessage("invalidDistrict") };
  }
  if (!isDistrictCurrentlyEnabled(district, platformConfig)) {
    const errMsg = `${district} is currently unavailable for worker onboarding.`;
    setFieldError("authWorkerDistrict", "authWorkerDistrictError", errMsg);
    return { success: false, error: errMsg };
  }

  const configuredServiceMatch = getAllConfiguredServices(platformConfig).some(
    (s) => s.name.toLowerCase() === String(service || "").trim().toLowerCase()
  );
  if (!service || (!validateService(service) && !configuredServiceMatch)) {
    setFieldError("authWorkerService", "authWorkerServiceError", "Please select a valid primary service.");
    return { success: false, error: "Please select a valid primary service." };
  }
  if (!isServiceCurrentlyEnabled(service, platformConfig)) {
    const errMsg = `The service category "${service}" is currently unavailable.`;
    setFieldError("authWorkerService", "authWorkerServiceError", errMsg);
    return { success: false, error: errMsg };
  }

  if (typeof experience !== "string" || experience.trim().length === 0 || !/^\d{1,2} years?$/i.test(experience.trim())) {
    setFieldError("authWorkerExperience", "authWorkerExperienceError", "Please select or enter valid years of experience.");
    return { success: false, error: "Please select or enter valid years of experience." };
  }

  const allowedAvailabilities = ["Available", "Busy", "Offline"];
  const safeAvailability = allowedAvailabilities.includes(availability) ? availability : "Available";

  const rateCheck = validateStartingRate(startingRateType, startingRateAmount);
  if (!rateCheck.valid) {
    const rateTargetId = ["visit_fee", "starting_at"].includes(rateCheck.type)
      ? "authWorkerStartingRateAmount"
      : "authWorkerStartingRateType";
    setFieldError(rateTargetId, "authWorkerStartingRateError", rateCheck.error);
    return { success: false, error: rateCheck.error };
  }

  const passCheck = validatePassword(password, confirmPassword);
  if (!passCheck.isValid) {
    const errorMsg = getSafeErrorMessage(passCheck.errorKey);
    setFieldError(
      passCheck.errorKey === "passwordsDoNotMatch" ? "authWorkerConfirmPassword" : "authWorkerPassword",
      passCheck.errorKey === "passwordsDoNotMatch" ? "authWorkerConfirmPasswordError" : "authWorkerPasswordError",
      errorMsg
    );
    return { success: false, error: errorMsg };
  }

  recordSecurityEvent("REGISTER_ATTEMPT", "worker");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please check your internet connection and try again.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const submitBtn = typeof document !== "undefined" ? document.getElementById("authWorkerRegisterSubmit") : null;
  const restoreBtn = setButtonLoading(submitBtn, "Creating account...");
  setAuthFeedback("Creating your worker account...", false);

  try {
    const firebaseReady = isFirebaseConfigured();
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && firebaseReady) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }

    if (firebaseReady && methods && auth) {
      let createdUser = null;
      let isRecoveredAccount = false;
      const normalizedEmail = email.toLowerCase().trim();
      pendingRegistrationEmail = normalizedEmail;

    try {
      setAuthStatus(AUTH_STATUS.LOADING);
      try {
        const userCredential = await methods.createUserWithEmailAndPassword(auth, email, password);
        createdUser = userCredential.user;
      } catch (authErr) {
        if (authErr?.code === "auth/email-already-in-use" && typeof methods.signInWithEmailAndPassword === "function") {
          try {
            const recoveryCredential = await methods.signInWithEmailAndPassword(auth, email, password);
            const candidateUser = recoveryCredential.user;
            const { db } = await initializeFirestoreClient();
            const firestoreMethods = await getFirestoreMethods();
            if (db && firestoreMethods && typeof firestoreMethods.getDoc === "function") {
              const existingDoc = await firestoreMethods.getDoc(firestoreMethods.doc(db, "users", candidateUser.uid));
              if (!existingDoc.exists()) {
                // Orphaned Auth user without Firestore profile: recover and complete profile setup
                createdUser = candidateUser;
                isRecoveredAccount = true;
              } else {
                if (typeof methods.signOut === "function") {
                  try { await methods.signOut(auth); } catch (_) {}
                }
                throw authErr;
              }
            } else {
              throw authErr;
            }
          } catch (recoveryErr) {
            throw authErr;
          }
        } else {
          throw authErr;
        }
      }

      pendingRegistrationUid = createdUser.uid;
      restoreBtn.updateText("Setting up profile...");
      setAuthFeedback("Setting up your worker profile...", false);
      const createdAt = new Date().toISOString();

      // Required profile creation in Firestore /users/{uid} and /workers/{uid} FIRST before non-blocking calls
      const { db } = await initializeFirestoreClient();
      const firestoreMethods = await getFirestoreMethods();
      if (!db || !firestoreMethods || typeof firestoreMethods.setDoc !== "function") {
        throw new Error("DATABASE_UNAVAILABLE: Firestore database client not available.");
      }

      const userDocRef = firestoreMethods.doc(db, "users", createdUser.uid);
      const workerDocRef = firestoreMethods.doc(db, "workers", createdUser.uid);

      if (typeof firestoreMethods.writeBatch === "function") {
        const batch = firestoreMethods.writeBatch(db);
        batch.set(userDocRef, {
          uid: createdUser.uid,
          name,
          email,
          phone,
          district,
          role: "worker",
          emailVerified: Boolean(createdUser.emailVerified),
          createdAt
        });
        const workerCreateDoc = {
          id: createdUser.uid,
          uid: createdUser.uid,
          name,
          district,
          service,
          experience: experience.trim(),
          availability: safeAvailability,
          startingRateType: rateCheck.type,
          rating: null,
          reviewCount: 0,
          isVerified: false,
          status: "pending",
          createdAt
        };
        if (rateCheck.amount !== null) {
          workerCreateDoc.startingRateAmount = rateCheck.amount;
        }
        batch.set(workerDocRef, workerCreateDoc);
        await batch.commit();
      } else {
        await firestoreMethods.setDoc(userDocRef, {
          uid: createdUser.uid,
          name,
          email,
          phone,
          district,
          role: "worker",
          emailVerified: Boolean(createdUser.emailVerified),
          createdAt
        });
        const workerCreateDoc = {
          id: createdUser.uid,
          uid: createdUser.uid,
          name,
          district,
          service,
          experience: experience.trim(),
          availability: safeAvailability,
          startingRateType: rateCheck.type,
          rating: null,
          reviewCount: 0,
          isVerified: false,
          status: "pending",
          createdAt
        };
        if (rateCheck.amount !== null) {
          workerCreateDoc.startingRateAmount = rateCheck.amount;
        }
        await firestoreMethods.setDoc(workerDocRef, workerCreateDoc);
      }

      saveApplicationProfile(createdUser.uid, {
        role: "worker",
        name,
        email,
        phone,
        district,
        service,
        experience: experience.trim(),
        availability: safeAvailability,
        startingRateType: rateCheck.type,
        startingRateAmount: rateCheck.amount,
        emailVerified: Boolean(createdUser.emailVerified),
        isVerified: false,
        status: "pending",
        authProvider: "firebase",
        createdAt
      });

      setCurrentUser({
        id: createdUser.uid,
        firebaseUid: createdUser.uid,
        role: "worker",
        name,
        email,
        phone,
        district,
        service,
        experience: experience.trim(),
        availability: safeAvailability,
        startingRateType: rateCheck.type,
        startingRateAmount: rateCheck.amount,
        workerId: null,
        emailVerified: Boolean(createdUser.emailVerified),
        isVerified: false,
        status: "pending",
        authProvider: "firebase",
        createdAt
      });

      // Non-blocking metadata and verification operations after database record is secured
      if (!isRecoveredAccount || !createdUser.displayName) {
        if (typeof methods.updateProfile === "function") {
          try {
            await methods.updateProfile(createdUser, { displayName: name });
          } catch {
            // Non-blocking
          }
        }
      }

      if (!createdUser.emailVerified && typeof methods.sendEmailVerification === "function") {
        try {
          await methods.sendEmailVerification(createdUser);
          recordSecurityEvent("EMAIL_VERIFICATION_SENT", "worker");
        } catch (verificationErr) {
          console.warn("[JKFixHub Auth] Worker email verification dispatch notice:", verificationErr?.message || verificationErr);
        }
      }

      recordSecurityEvent("REGISTER_SUCCESS", "worker");
      updateAccountControls();
      showAccountView();
      setAuthFeedback("Worker account created! A verification link has been sent to your email. Your profile is pending administrative verification.", false);
      return { success: true, recovered: isRecoveredAccount };
    } catch (error) {
      recordSecurityEvent("FIREBASE_AUTH_ERROR");
      setAuthStatus(AUTH_STATUS.ERROR, error?.code || "auth-error");

      if (createdUser) {
        console.warn("[JKFixHub Auth] Worker registration profile creation notice:", error?.message || error);

        const isPermDenied = /permission[- ]denied/i.test(String(error?.code || error?.message || ""));
        let rolledBack = false;
        if (!isRecoveredAccount && isPermDenied) {
          try {
            if (typeof methods.deleteUser === "function") {
              await methods.deleteUser(createdUser);
              rolledBack = true;
            } else if (typeof createdUser.delete === "function") {
              await createdUser.delete();
              rolledBack = true;
            }
          } catch (rollbackErr) {
            console.warn("[JKFixHub Auth] Worker auth rollback notice:", rollbackErr?.message || rollbackErr);
          }
        }

        const isRecoverable = !isPermDenied && (
          error?.code === "unavailable" ||
          error?.code === "deadline-exceeded" ||
          error?.code === "network-request-failed" ||
          (typeof navigator !== "undefined" && navigator.onLine === false) ||
          error?.message?.toLowerCase().includes("network") ||
          error?.message?.toLowerCase().includes("fetch")
        );

        if (!isRecoverable) {
          clearCurrentUser();
          if (!rolledBack && typeof methods.signOut === "function") {
            try {
              await methods.signOut(auth);
            } catch (_) {}
          }
          updateAccountControls();
        } else {
          console.info("[JKFixHub Auth] Preserving authenticated worker session for recovery after recoverable error.");
        }

        const safeMessage = isPermDenied
          ? "Worker registration is currently paused or unavailable. No active profile was created."
          : "Worker account was created, but setting up your profile encountered an error. Please try signing in or contact support.";
        setAuthFeedback(safeMessage, true);
        return { success: false, error: safeMessage, partialFailure: !rolledBack, rolledBack, recoverable: isRecoverable };
      }

      const safeMessage = mapFirebaseAuthError(error);
      setAuthFeedback(safeMessage, true);
      return { success: false, error: safeMessage };
    } finally {
      if (pendingRegistrationUid === createdUser?.uid) {
        pendingRegistrationUid = null;
      }
      if (pendingRegistrationEmail === normalizedEmail) {
        pendingRegistrationEmail = null;
      }
    }
  }

  // Session Fallback
  const createdAt = new Date().toISOString();
  const demoUid = `wrk-${Date.now().toString(36)}`;
  saveApplicationProfile(demoUid, {
    role: "worker",
    name,
    email,
    phone,
    district,
    service,
    experience: experience.trim(),
    availability: safeAvailability,
    emailVerified: false,
    isVerified: false,
    status: "pending",
    authProvider: "demo",
    createdAt
  });

  setCurrentUser({
    id: demoUid,
    firebaseUid: null,
    role: "worker",
    name,
    email,
    phone,
    district,
    service,
    experience: experience.trim(),
    availability: safeAvailability,
    workerId: null,
    emailVerified: false,
    isVerified: false,
    authProvider: "demo",
    createdAt
  });

  recordSecurityEvent("REGISTER_SUCCESS", "worker");
  updateAccountControls();
  showAccountView();
  setAuthFeedback("Worker account created in session mode (Pending Verification).", false);
  return { success: true };
  } finally {
    restoreBtn();
  }
}

/**
 * Resolves application profile for an authenticated Firebase user.
 * Diagnoses role and fields across /users, /workers, /admins, and auth metadata.
 * Safely handles missing or legacy Firestore documents without signing the user out.
 */
export async function resolveUserProfile(firebaseUser, { attemptSelfHeal = true } = {}) {
  if (!firebaseUser?.uid) return null;

  const uid = firebaseUser.uid;
  const authEmail = firebaseUser.email || "";
  const authDisplayName = firebaseUser.displayName || "";
  const isEmailVerified = Boolean(firebaseUser.emailVerified);

  let cachedProfile = getApplicationProfile(uid);

  let role = null;
  let name = authDisplayName || cachedProfile?.name || null;
  let email = authEmail || cachedProfile?.email || null;
  let phone = firebaseUser.phoneNumber || cachedProfile?.phone || null;
  let district = cachedProfile?.district || null;
  let service = cachedProfile?.service || null;
  let experience = cachedProfile?.experience || null;
  let availability = cachedProfile?.availability || "Available";
  let startingRate = normalizeStartingRateFields(cachedProfile);
  let workerId = cachedProfile?.workerId || null;
  let isVerified = Boolean(cachedProfile?.isVerified);
  let status = cachedProfile?.status || null;
  let createdAt = cachedProfile?.createdAt || null;

  let db = null;
  let firestoreMethods = null;

  // Track each collection lookup explicitly: { exists, data, error }
  const adminLookup = { exists: false, data: null, error: null };
  const workerLookup = { exists: false, data: null, error: null };
  const userLookup = { exists: false, data: null, error: null };
  const deletionLookup = { exists: false, data: null, error: null, isActive: false };

  let roleResolutionUncertain = false;

  try {
    const firestoreClient = await initializeFirestoreClient();
    db = firestoreClient?.db;
    firestoreMethods = await getFirestoreMethods();

    if (db && firestoreMethods && typeof firestoreMethods.getDoc === "function") {
      // 1. Authoritative Deletion Check (/deletionJobs/{uid})
      // Prevents profile self-healing and personal info restoration during active deletion
      try {
        const delDocRef = firestoreMethods.doc(db, "deletionJobs", uid);
        const delSnap = await firestoreMethods.getDoc(delDocRef);
        if (delSnap.exists()) {
          deletionLookup.exists = true;
          deletionLookup.data = delSnap.data() || {};
          const dState = deletionLookup.data.state || "";
          if (["INITIATED", "SANITIZING", "AUTH_DELETING", "RECONCILING", "COMPLETED"].includes(dState)) {
            deletionLookup.isActive = true;
          }
        }
      } catch (delErr) {
        deletionLookup.error = delErr;
        console.warn("[JKFixHub Auth] /deletionJobs lookup notice:", delErr?.message || delErr);
      }

      // 2. Authoritative Admin Check (/admins/{uid})
      // Always inspect /admins/{uid} first to ensure a customer role in /users/{uid}
      // never masks a valid active administrator account.
      try {
        const adminDocRef = firestoreMethods.doc(db, "admins", uid);
        const adminSnap = await firestoreMethods.getDoc(adminDocRef);
        if (adminSnap.exists()) {
          adminLookup.exists = true;
          adminLookup.data = adminSnap.data() || {};
        }
      } catch (adminErr) {
        adminLookup.error = adminErr;
        console.warn("[JKFixHub Auth] /admins lookup notice:", adminErr?.message || adminErr);
      }

      // 3. Authoritative Worker Check (/workers/{uid})
      // Always inspect /workers/{uid} to ensure an existing worker profile is never
      // masked by a customer role in /users/{uid}.
      try {
        const workerDocRef = firestoreMethods.doc(db, "workers", uid);
        const workerSnap = await firestoreMethods.getDoc(workerDocRef);
        if (workerSnap.exists()) {
          workerLookup.exists = true;
          workerLookup.data = workerSnap.data() || {};
        }
      } catch (workerErr) {
        workerLookup.error = workerErr;
        console.warn("[JKFixHub Auth] /workers lookup notice:", workerErr?.message || workerErr);
      }

      // 4. Inspect /users/{uid}
      try {
        const userDocRef = firestoreMethods.doc(db, "users", uid);
        const userSnap = await firestoreMethods.getDoc(userDocRef);
        if (userSnap.exists()) {
          userLookup.exists = true;
          userLookup.data = userSnap.data() || {};
        }
      } catch (userErr) {
        userLookup.error = userErr;
        console.warn("[JKFixHub Auth] /users lookup notice:", userErr?.message || userErr);
      }
    }
  } catch (fsErr) {
    console.warn("[JKFixHub Auth] Firestore client unavailable:", fsErr?.message || fsErr);
  }

  // Populate basic user details from /users/{uid} if available
  if (userLookup.exists && userLookup.data) {
    const uData = userLookup.data;
    name = uData.name || uData.displayName || name;
    email = uData.email || email;
    phone = uData.phone || phone;
    district = uData.district || district;
    createdAt = uData.createdAt || createdAt;
  }

  // ==========================================
  // AUTHORITATIVE ROLE RESOLUTION HIERARCHY
  // ==========================================

  // A. Admin Role Resolution (Requires authoritative /admins/{uid} active === true)
  if (adminLookup.exists && adminLookup.data?.active === true && adminLookup.data?.role === "admin") {
    role = "admin";
    name = adminLookup.data.displayName || name || "Platform Administrator";
    email = adminLookup.data.email || email;
    phone = adminLookup.data.phone || phone;
    district = adminLookup.data.district || district;
    createdAt = adminLookup.data.createdAt || createdAt;
  }

  // B. Worker Role Resolution (Requires authoritative /workers/{uid} or valid worker profile)
  if (!role) {
    if (workerLookup.exists && workerLookup.data) {
      role = "worker";
      const wData = workerLookup.data;
      name = name || wData.name;
      district = district || wData.district;
      service = wData.service || service;
      experience = wData.experience || experience;
      availability = wData.availability || availability;
      startingRate = normalizeStartingRateFields(wData);
      isVerified = Boolean(wData.isVerified);
      status = wData.status || (isVerified ? "active" : "pending");
      createdAt = createdAt || wData.createdAt;
    } else if (workerLookup.error) {
      // Failed Firestore read - distinguish from a missing document!
      // Do not permanently downgrade a worker because of a temporary network error.
      if (cachedProfile?.role === "worker" || userLookup.data?.role === "worker") {
        role = "worker";
        service = cachedProfile?.service || service;
        experience = cachedProfile?.experience || experience;
        availability = cachedProfile?.availability || availability;
        isVerified = Boolean(cachedProfile?.isVerified);
        status = cachedProfile?.status || status;
        roleResolutionUncertain = true;
      }
    }
  }

  // C. Customer / User Document Role Fallback
  if (!role) {
    if (userLookup.exists && userLookup.data) {
      const rawRole = userLookup.data.role || userLookup.data.userType || userLookup.data.type;
      if (typeof rawRole === "string") {
        const normalized = rawRole.toLowerCase().trim();
        // ORDINARY USERS CANNOT ASSIGN THEMSELVES ADMIN PRIVILEGES
        if (normalized === "admin") {
          // If adminLookup was false or failed, reject self-assigned admin
          console.warn("[JKFixHub Auth] Self-assigned or unverified admin role in /users rejected for:", uid);
          role = "customer";
        } else if (normalized === "worker") {
          if (workerLookup.exists) {
            role = "worker";
          } else if (workerLookup.error) {
            role = "worker";
            roleResolutionUncertain = true;
          } else {
            // Worker document confirmed missing; treat as customer
            role = "customer";
          }
        } else if (isSupportedRole(normalized)) {
          role = normalized;
        }
      }
    }
  }

  // D. Offline / Cached Role Handling
  if (!role) {
    if (cachedProfile?.role && isSupportedRole(cachedProfile.role)) {
      // Do not treat cached client-side role data as authoritative admin permission!
      if (cachedProfile.role === "admin") {
        if (adminLookup.exists === false && !adminLookup.error) {
          console.warn("[JKFixHub Auth] Cached admin role discarded because /admins document is missing:", uid);
          role = "customer";
        } else if (adminLookup.error) {
          // Offline session with cached admin: do not grant unverified admin access
          console.warn("[JKFixHub Auth] Offline admin session unverified; defaulting to customer for safety:", uid);
          role = "customer";
        } else {
          role = "customer";
        }
      } else {
        role = cachedProfile.role;
        if (role === "worker" && workerLookup.error) {
          roleResolutionUncertain = true;
        }
      }
    } else {
      role = "customer";
    }
  }

  name = name || authDisplayName || (role === "worker" ? "Worker" : (role === "admin" ? "Platform Administrator" : "Customer"));
  email = email || authEmail;
  createdAt = createdAt || new Date().toISOString();

  // ==========================================
  // SAFE PROFILE SELF-HEALING (FAIL-CLOSED)
  // ==========================================
  // Self-heal is strictly gated:
  // 1. attemptSelfHeal must be enabled
  // 2. /users/{uid} document must be authoritatively confirmed missing (userLookup.exists === false and no userLookup.error)
  // 3. No active or completed account deletion in progress (deletionLookup.isActive === false)
  // 4. Role resolution must NOT be uncertain (e.g., worker lookup must not have failed with network error)
  // 5. Only "customer" or "worker" can self-heal; NEVER "admin"
  const canSelfHeal =
    attemptSelfHeal &&
    userLookup.exists === false &&
    !userLookup.error &&
    !deletionLookup.isActive &&
    !roleResolutionUncertain &&
    !workerLookup.error &&
    (role === "customer" || role === "worker") &&
    db &&
    firestoreMethods &&
    typeof firestoreMethods.setDoc === "function";

  if (canSelfHeal) {
    try {
      const healPayload = {
        uid,
        name,
        email,
        role,
        emailVerified: isEmailVerified,
        createdAt
      };
      if (phone) healPayload.phone = phone;
      if (district) healPayload.district = district;
      const userDocRef = firestoreMethods.doc(db, "users", uid);
      firestoreMethods.setDoc(userDocRef, healPayload, { merge: true }).catch((err) => {
        console.warn("[JKFixHub Auth] Non-blocking /users self-heal write notice:", err?.message || err);
      });
    } catch (healSyncErr) {
      console.warn("[JKFixHub Auth] Non-blocking self-heal setup notice:", healSyncErr?.message || healSyncErr);
    }
  } else if (deletionLookup.isActive) {
    console.info("[JKFixHub Auth] Self-heal suppressed: Account deletion is in progress or completed for:", uid);
  } else if (roleResolutionUncertain || workerLookup.error) {
    console.info("[JKFixHub Auth] Self-heal suppressed: Role resolution is uncertain or transient network error occurred for:", uid);
  }

  const effectiveStatus = status || (userLookup.exists && userLookup.data?.status ? userLookup.data.status : (role === "worker" ? "pending" : "active"));
  // Worker-facing suspension reason comes strictly from private /users/{uid}, never internal adminNotes
  const suspensionReason =
    (userLookup.exists && userLookup.data?.suspensionReason) ||
    null;

  const customerVerification = role === "customer"
    ? normalizeCustomerVerification(userLookup.exists ? userLookup.data : cachedProfile)
    : null;
  const workerVerification = role === "worker"
    ? normalizeWorkerVerification(workerLookup.exists ? workerLookup.data : cachedProfile)
    : null;

  if (role === "customer") {
    isVerified = isCustomerOfficiallyVerified(userLookup.exists ? userLookup.data : cachedProfile);
  } else if (role === "worker") {
    isVerified = isWorkerOfficiallyVerified(workerLookup.exists ? workerLookup.data : cachedProfile);
  }

  return {
    role,
    name,
    email,
    phone,
    district,
    service,
    experience,
    availability,
    startingRateType: startingRate.startingRateType,
    startingRateAmount: startingRate.startingRateAmount,
    workerId: workerId || (role === "worker" ? uid : null),
    emailVerified: isEmailVerified,
    isVerified: Boolean(isVerified),
    customerVerification,
    workerVerification,
    status: effectiveStatus,
    suspensionReason,
    authProvider: "firebase",
    deletionActive: deletionLookup.isActive,
    createdAt
  };
}

/**
 * Signs in an existing user with Email and Password.
 * Routes to Customer or Worker experience based on profile;
 * Admin remains strictly separate via admin.html.
 */
export async function signInUser({ email, password }) {
  clearAuthFieldErrors();

  const isEmailValid = validateEmail(email);
  if (!isEmailValid) {
    setFieldError("authSignInEmail", "authSignInEmailError", getSafeErrorMessage("invalidEmail"));
    return { success: false, error: getSafeErrorMessage("invalidEmail") };
  }

  if (typeof password !== "string" || !password) {
    setFieldError("authSignInPassword", "authSignInPasswordError", getSafeErrorMessage("invalidPassword"));
    return { success: false, error: getSafeErrorMessage("invalidPassword") };
  }

  if (isSigningIn) {
    return { success: false, inProgress: true };
  }

  const normalizedEmail = email.toLowerCase().trim();
  recordSecurityEvent("LOGIN_ATTEMPT");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please check your internet connection and try again.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const submitBtn = typeof document !== "undefined" ? document.getElementById("authSignInSubmit") : null;
  const restoreBtn = setButtonLoading(submitBtn, "Signing in...");
  setAuthFeedback("Signing in to your account...", false);
  isSigningIn = true;

  try {
    const firebaseReady = isFirebaseConfigured();
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && firebaseReady) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }

    if (firebaseReady && methods && auth) {
      try {
        setAuthStatus(AUTH_STATUS.LOADING);
        const userCredential = await methods.signInWithEmailAndPassword(auth, normalizedEmail, password);
        const user = userCredential.user;

        restoreBtn.updateText("Opening dashboard...");
        setAuthFeedback("Loading your profile...", false);

        const profile = await resolveUserProfile(user, { attemptSelfHeal: true });

        const currentUser = {
          id: user.uid,
          firebaseUid: user.uid,
          role: profile.role,
          name: profile.name,
          email: profile.email || user.email,
          phone: profile.phone || null,
          district: profile.district || null,
          service: profile.service || null,
          experience: profile.experience || null,
          availability: profile.availability || "Available",
          workerId: profile.workerId || null,
          emailVerified: Boolean(user.emailVerified),
          isVerified: Boolean(profile.isVerified),
          customerVerification: profile.customerVerification || null,
          workerVerification: profile.workerVerification || null,
          status: profile.status || (profile.role === "worker" ? "pending" : "active"),
          suspensionReason: profile.suspensionReason || null,
          authProvider: "firebase",
          createdAt: profile.createdAt || new Date().toISOString()
        };

        saveApplicationProfile(user.uid, {
          ...profile,
          emailVerified: Boolean(user.emailVerified),
          authProvider: "firebase"
        });

        persistSessionUser(currentUser);
        resolveAuthReady(currentUser);
        setCurrentUser(currentUser);
        setAuthStatus(AUTH_STATUS.AUTHENTICATED);
        recordSecurityEvent("AUTH_STATE_CHANGED", currentUser.role);
        updateAccountControls();

        if (currentUser.role === "admin") {
          setAuthFeedback("Signed in as Administrator. Redirecting to Admin Portal...", false);
          try {
            closeModal("authModal");
            redirectToAdminPortal();
          } catch (uiErr) {
            console.warn("[JKFixHub Auth] Admin dashboard navigation notice:", uiErr?.message || uiErr);
          }
        } else if (currentUser.role === "worker") {
          try {
            closeModal("customerRequestsModal");
            closeModal("customerRequestDetailsModal");
            const signedOutView = document.getElementById("authSignedOutView");
            if (signedOutView) signedOutView.hidden = true;
            if (typeof window !== "undefined") {
              window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#worker-dashboard`);
            }
            openModal("authModal");
            openWorkerDashboard();
          } catch (uiErr) {
            console.warn("[JKFixHub Auth] Worker dashboard navigation notice:", uiErr?.message || uiErr);
          }
          setAuthFeedback("Signed in successfully.", false);
          try {
            updateRoleBasedHome();
          } catch (_) {}
        } else {
          try {
            closeModal("authModal");
            if (typeof window !== "undefined") {
              window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#requests`);
            }
          } catch (uiErr) {
            console.warn("[JKFixHub Auth] Modal close notice:", uiErr?.message || uiErr);
          }
          setAuthFeedback("Signed in successfully.", false);
          try {
            updateRoleBasedHome();
          } catch (_) {}
          try {
            await openCustomerRequests();
          } catch (_) {}
        }

        return { success: true, role: currentUser.role };
      } catch (error) {
        recordSecurityEvent("FIREBASE_AUTH_ERROR");
        setAuthStatus(AUTH_STATUS.ERROR, error?.code || "auth-error");
        const safeMessage = mapFirebaseAuthError(error);
        setAuthFeedback(safeMessage, true);
        setFieldError("authSignInPassword", "authSignInPasswordError", safeMessage);
        return { success: false, error: safeMessage };
      }
    }

    // If Firebase credentials are not yet configured
    setAuthFeedback("Authentication service is temporarily unavailable. Please try again shortly.", true);
    return {
      success: false,
      error: "Firebase Authentication credentials not configured."
    };
  } finally {
    isSigningIn = false;
    restoreBtn();
  }
}

/**
 * Resends email verification to the authenticated Firebase user.
 */
export async function resendVerificationEmail({ returnResult = false, silentDom = false } = {}) {
  const user = getCurrentUser();
  const resendBtn = (!silentDom && typeof document !== "undefined") ? document.getElementById("authResendVerification") : null;
  const feedback = (!silentDom && typeof document !== "undefined") ? document.getElementById("authVerificationActionFeedback") : null;

  const formatOutput = (success, message) => (returnResult ? { success, message } : success);

  if (!user || user.authProvider !== "firebase") {
    const msg = "Verification email cannot be resent for this account.";
    if (feedback) {
      setTextContent(feedback, msg);
      feedback.hidden = false;
    }
    return formatOutput(false, msg);
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const msg = "Network connection error. Please reconnect to the internet.";
    if (feedback) {
      setTextContent(feedback, msg);
      feedback.hidden = false;
    }
    return formatOutput(false, msg);
  }

  const restoreBtn = resendBtn ? setButtonLoading(resendBtn, "Sending email...") : () => {};
  if (feedback) {
    setTextContent(feedback, "Sending verification email...");
    feedback.hidden = false;
  }

  try {
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && isFirebaseConfigured()) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }
    if (methods && auth?.currentUser && typeof methods.sendEmailVerification === "function") {
      try {
        await methods.sendEmailVerification(auth.currentUser);
        recordSecurityEvent("EMAIL_VERIFICATION_SENT", user.role);
        const msg = "Verification email resent! Check your inbox and spam folder.";
        if (feedback) {
          setTextContent(feedback, msg);
          feedback.hidden = false;
        }
        return formatOutput(true, msg);
      } catch (error) {
        recordSecurityEvent("EMAIL_VERIFICATION_FAILED", user.role);
        const msg = mapFirebaseAuthError(error);
        if (feedback) {
          setTextContent(feedback, msg);
          feedback.hidden = false;
        }
        return formatOutput(false, msg);
      }
    }

    return formatOutput(false, "Unable to reach authentication service right now.");
  } finally {
    restoreBtn();
  }
}

/**
 * Refreshes current user's email verification status by reloading Firebase user
 * and forcing a token refresh. Updates profile, in-memory currentUser, and UI.
 *
 * @param {object} [options]
 * @param {boolean} [options.silent=false] When true, skips button loading states and unverified UI warnings.
 * @returns {Promise<{ success: boolean, verified: boolean, message?: string, error?: string }>}
 */
export async function refreshUserVerificationStatus({ silent = false } = {}) {
  const user = getCurrentUser();
  const refreshBtn = (!silent && typeof document !== "undefined") ? document.getElementById("authRefreshVerification") : null;
  const feedback = (!silent && typeof document !== "undefined") ? document.getElementById("authVerificationActionFeedback") : null;

  if (!user || user.authProvider !== "firebase") {
    const msg = "Verification status cannot be checked for this account.";
    if (feedback) {
      setTextContent(feedback, msg);
      feedback.hidden = false;
    }
    return { success: false, verified: false, error: msg };
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please reconnect to the internet.";
    if (feedback) {
      setTextContent(feedback, errorMsg);
      feedback.hidden = false;
    }
    return { success: false, verified: false, error: errorMsg };
  }

  const restoreBtn = refreshBtn ? setButtonLoading(refreshBtn, "Checking status...") : () => {};
  if (feedback) {
    setTextContent(feedback, "Checking verification status with Firebase...");
    feedback.hidden = false;
  }

  try {
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && isFirebaseConfigured()) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }

    if (methods && auth?.currentUser) {
      try {
        if (typeof methods.reload === "function") {
          await methods.reload(auth.currentUser);
        }
        if (typeof methods.getIdToken === "function") {
          await methods.getIdToken(auth.currentUser, true);
        }

        const isVerified = Boolean(auth.currentUser.emailVerified);
        const wasVerified = Boolean(user.emailVerified);

        const existingProfile = getApplicationProfile(user.id);
        saveApplicationProfile(user.id, {
          ...(existingProfile || {}),
          emailVerified: isVerified
        });

        const updatedUser = {
          ...user,
          emailVerified: isVerified
        };
        setCurrentUser(updatedUser);
        persistSessionUser(updatedUser);

        if (isVerified) {
          try {
            const { db } = await initializeFirestoreClient();
            const firestoreMethods = await getFirestoreMethods();
            if (db && firestoreMethods && typeof firestoreMethods.updateDoc === "function") {
              const userDocRef = firestoreMethods.doc(db, "users", user.id);
              await firestoreMethods.updateDoc(userDocRef, {
                emailVerified: true,
                updatedAt: new Date().toISOString()
              });
            }
          } catch (dbErr) {
            console.warn("[JKFixHub Auth] Firestore user verification sync notice:", dbErr?.message || dbErr);
          }
        }

        const authModalOpen = typeof document !== "undefined" && Boolean(document.getElementById("authModal")?.classList.contains("open"));
        if (!silent || isVerified !== wasVerified) {
          recordSecurityEvent("AUTH_STATE_CHANGED", user.role);
          updateAccountControls();
          if (authModalOpen) {
            showAccountView(true);
          }
        }

        const msg = isVerified
          ? (user.role === "customer"
              ? "✓ Email verified successfully! You can now submit service requests."
              : "✓ Email verified successfully!")
          : "Email is not verified yet. Please check your inbox and click the verification link, then check status again.";

        if (isVerified && authModalOpen && (!silent || isVerified !== wasVerified)) {
          setAccountFeedback(msg, false);
        }
        if (feedback) {
          setTextContent(feedback, msg);
          feedback.hidden = false;
        }

        if (typeof document !== "undefined" && isVerified !== wasVerified) {
          document.dispatchEvent(new CustomEvent("jkfixhub:verification-updated", {
            detail: { verified: isVerified, uid: user.id }
          }));
        }

        return { success: true, verified: isVerified, message: msg };
      } catch (error) {
        recordSecurityEvent("FIREBASE_AUTH_ERROR", user.role);
        const safeMessage = mapFirebaseAuthError(error);
        if (feedback) {
          setTextContent(feedback, safeMessage);
          feedback.hidden = false;
        }
        return { success: false, verified: false, error: safeMessage };
      }
    }

    return { success: false, verified: false, error: "Auth service unavailable." };
  } finally {
    restoreBtn();
  }
}

/**
 * Sends a password reset email to the specified email address.
 * Preserves standard error mapping and security event logging.
 *
 * @param {string} email
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
export async function sendPasswordReset(email) {
  clearAuthFieldErrors();
  const isEmailValid = validateEmail(email);
  if (!isEmailValid) {
    return { success: false, error: getSafeErrorMessage("invalidEmail") };
  }

  const firebaseReady = isFirebaseConfigured();
  const methods = await getFirebaseAuthMethods();
  let auth = getFirebaseAuth();
  if (!auth && firebaseReady) {
    const client = await initializeFirebaseClient();
    auth = client?.auth;
  }

  if (firebaseReady && methods && auth && typeof methods.sendPasswordResetEmail === "function") {
    try {
      await methods.sendPasswordResetEmail(auth, email.trim());
      return { success: true };
    } catch (error) {
      if (error?.code === "auth/user-not-found") {
        // Prevent email enumeration: report success neutrally even if user does not exist
        return { success: true };
      }
      recordSecurityEvent("FIREBASE_AUTH_ERROR");
      return { success: false, error: mapFirebaseAuthError(error) };
    }
  }

  return { success: false, error: "Password reset service is temporarily unavailable." };
}

let isResettingPassword = false;

/**
 * Handles password reset submission with email validation,
 * loading state, duplicate submission guard, and neutral messaging.
 *
 * @param {string} email
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
export async function handlePasswordResetSubmit(email) {
  if (isResettingPassword) return { success: false, error: "In-flight request" };

  clearAuthFieldErrors();
  const trimmedEmail = typeof email === "string" ? email.trim() : "";
  if (!trimmedEmail) {
    const errorMsg = "Email address is required.";
    setFieldError("authPasswordResetEmail", "authPasswordResetEmailError", errorMsg);
    return { success: false, error: errorMsg };
  }

  if (!validateEmail(trimmedEmail)) {
    const errorMsg = getSafeErrorMessage("invalidEmail");
    setFieldError("authPasswordResetEmail", "authPasswordResetEmailError", errorMsg);
    return { success: false, error: errorMsg };
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please check your internet connection and try again.";
    setAuthFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const submitBtn = document.getElementById("authPasswordResetSubmit");
  const emailInput = document.getElementById("authPasswordResetEmail");
  const restoreBtn = setButtonLoading(submitBtn, "Sending Reset Link...");

  isResettingPassword = true;
  if (emailInput) {
    emailInput.disabled = true;
  }
  setAuthFeedback("Sending password reset email...", false);

  try {
    const result = await sendPasswordReset(trimmedEmail);
    if (result.success) {
      setAuthFeedback("If an account exists for this email address, a password reset link has been sent. Please check your inbox.", false);
      if (emailInput) {
        emailInput.value = "";
      }
      return { success: true };
    } else {
      setAuthFeedback(result.error || "Password reset service is temporarily unavailable.", true);
      return { success: false, error: result.error };
    }
  } catch (err) {
    recordSecurityEvent("FIREBASE_AUTH_ERROR");
    const safeError = mapFirebaseAuthError(err);
    setAuthFeedback(safeError, true);
    return { success: false, error: safeError };
  } finally {
    isResettingPassword = false;
    restoreBtn();
    if (emailInput) {
      emailInput.disabled = false;
    }
  }
}

/**
 * Signs out current user (Firebase signOut + application cleanup).
 */
export async function signOutUser() {
  const role = getUserRole();
  recordSecurityEvent("LOGOUT", role);

  const logoutBtns = typeof document !== "undefined"
    ? [document.getElementById("authLogout"), document.getElementById("authLogoutFromDashboard"), document.getElementById("adminLogoutButton")].filter(Boolean)
    : [];
  const restores = logoutBtns.map((btn) => setButtonLoading(btn, "Signing out..."));

  try {
    const methods = await getFirebaseAuthMethods();
    let auth = getFirebaseAuth();
    if (!auth && isFirebaseConfigured()) {
      const client = await initializeFirebaseClient();
      auth = client?.auth;
    }
    if (methods && auth && typeof methods.signOut === "function") {
      try {
        await methods.signOut(auth);
      } catch {
        // Clean up locally regardless
      }
    }

    clearPersistedSession();
    try { sessionStorage.removeItem("jkfixhub_compare_uids"); } catch (_) {}
    demoLogout();

    closeModal("authModal");
    const modalEl = document.querySelector("#authModal .modal");
    if (modalEl?.classList.contains("worker-dashboard-open")) {
      modalEl.classList.remove("worker-dashboard-open");
    }
    closeModal("customerRequestsModal");
    closeModal("customerRequestDetailsModal");
    closeModal("chatModal");

    clearAuthHash();
    if (typeof window !== "undefined" && window.history?.replaceState) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }

    try {
      const navModule = await import("./navigation.js");
      if (typeof navModule.setView === "function") navModule.setView("home");
    } catch (_) {}

    try {
      updateRoleBasedHome();
    } catch (_) {}

    updateAccountControls();
    showSignedOutView(false);
    setAuthFeedback("Signed out.", false);
  } finally {
    restores.forEach((r) => r());
  }
}

/**
 * Built-in demo login for rapid testing without credentials.
 */
export function demoLogin(role) {
  if (!isSupportedRole(role) || role === "admin") {
    recordSecurityEvent("ROLE_CHANGE_ATTEMPT", role);
    return false;
  }

  recordSecurityEvent("LOGIN_ATTEMPT", role);
  const createdAt = new Date().toISOString();

  if (role === "customer") {
    const custUser = {
      id: "demo-customer",
      firebaseUid: null,
      role: "customer",
      name: "Demo Customer",
      email: null,
      emailVerified: false,
      phone: null,
      photo: null,
      district: null,
      isVerified: false,
      authProvider: "demo",
      createdAt
    };
    setCurrentUser(custUser);
    persistSessionUser(custUser);
    resolveAuthReady(custUser);
    updateAccountControls();
    try {
      updateRoleBasedHome();
    } catch (_) {}
    return true;
  }

  if (role === "worker") {
    const worker = getWorkerById(1);
    if (!worker) throw new Error("The demo worker account is unavailable.");
    const wrkUser = {
      id: `demo-worker-${worker.id}`,
      firebaseUid: null,
      role: "worker",
      workerId: worker.id,
      name: worker.name,
      email: null,
      emailVerified: false,
      phone: null,
      photo: null,
      district: worker.district,
      isVerified: true,
      authProvider: "demo",
      createdAt
    };
    setCurrentUser(wrkUser);
    persistSessionUser(wrkUser);
    resolveAuthReady(wrkUser);
    updateAccountControls();
    try {
      updateRoleBasedHome();
    } catch (_) {}
    return true;
  }

  return false;
}

/**
 * Clean up local session state on logout.
 */
export function demoLogout() {
  closeChat(false);
  stopRequestSuccessSubscription();
  stopCustomerDetailsSubscription();
  stopWorkerDashboardSubscription();
  clearSessionScopedCaches();
  resetDemoChatState();
  clearCurrentUser();
  clearRequestState();
  customerVerificationDismissed = false;
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem("jk_dismiss_verification_customer");
      const keysToRemove = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith("jkfixhub_draft_booking_") || k.startsWith("jkfixhub_draft_review_"))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => sessionStorage.removeItem(k));
    }
  } catch (_) {}
  updateAccountControls();
}

/**
 * Helper to build accessible JK menu item buttons.
 */
function createJkMenuItem(icon, text, action, variant = "") {
  if (typeof document === "undefined") return null;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `jk-menu-item${variant ? ` jk-menu-item-${variant}` : ""}`;
  btn.setAttribute("data-jk-action", action);
  if (btn.dataset) {
    btn.dataset.jkAction = action;
  }

  const iconSpan = document.createElement("span");
  iconSpan.className = "jk-item-icon";
  iconSpan.setAttribute("aria-hidden", "true");
  setTextContent(iconSpan, icon);

  const textSpan = document.createElement("span");
  textSpan.className = "jk-item-text";
  setTextContent(textSpan, text);

  if (typeof btn.append === "function") {
    btn.append(iconSpan, textSpan);
  } else if (typeof btn.appendChild === "function") {
    btn.appendChild(iconSpan);
    btn.appendChild(textSpan);
  } else if (Array.isArray(btn.children)) {
    btn.children.push(iconSpan, textSpan);
  }
  return btn;
}

/**
 * Synchronizes the top-right JK logo/button and its role-aware menu.
 */
export function updateJkMenu() {
  if (typeof document === "undefined") return;
  try {
    const menuBtn = document.getElementById("jkMenuButton");
    const badgeEl = document.getElementById("jkBadge");
    const labelEl = document.getElementById("jkLabel");
    const userNameEl = document.getElementById("jkDropdownUserName");
    const userRoleEl = document.getElementById("jkDropdownUserRole");
    const itemsContainer = document.getElementById("jkDropdownItems");
    if (!menuBtn || !itemsContainer) return;

    const user = getCurrentUser();
    const role = getUserRole();
    const authed = isAuthenticated();
    const worker = role === "worker" && user?.workerId ? getWorkerById(user.workerId) : null;
    const displayName = worker?.name || user?.name || "";
    const firstName = displayName ? displayName.split(" ")[0] : "";

    const badgeInitialsEl = document.getElementById("jkBadgeInitials");
    if (authed) {
      if (labelEl) setTextContent(labelEl, firstName || (role === "worker" ? "Worker" : "Account"));
      const initials = (worker?.initials || (displayName ? displayName.slice(0, 2).toUpperCase() : "JK"));
      if (badgeInitialsEl) {
        setTextContent(badgeInitialsEl, initials);
        if (badgeEl) badgeEl.setAttribute("data-jk-badge-mode", "initials");
      } else if (badgeEl) {
        setTextContent(badgeEl, initials);
      }
      menuBtn.setAttribute("aria-label", `${displayName || "User"} account menu`);
    } else {
      if (labelEl) setTextContent(labelEl, "Sign In");
      if (badgeInitialsEl) {
        setTextContent(badgeInitialsEl, "JK");
        if (badgeEl) badgeEl.setAttribute("data-jk-badge-mode", "monogram");
      } else if (badgeEl) {
        setTextContent(badgeEl, "JK");
      }
      menuBtn.setAttribute("aria-label", "Open JK FixHub menu");
    }

    if (userNameEl) {
      setTextContent(userNameEl, authed ? (displayName || "My Account") : "Welcome to JK FixHub");
    }
    if (userRoleEl) {
      if (!authed) {
        setTextContent(userRoleEl, "Find & book local services in Kashmir");
      } else if (role === "admin") {
        setTextContent(userRoleEl, "Platform Administrator");
      } else if (role === "worker") {
        setTextContent(userRoleEl, `Worker • ${worker?.service || "Technician"}`);
      } else {
        setTextContent(userRoleEl, `Customer Account • ${user?.district || "J&K"}`);
      }
    }

    if (typeof itemsContainer.replaceChildren === "function") {
      itemsContainer.replaceChildren();
    } else if ("innerHTML" in itemsContainer) {
      itemsContainer.innerHTML = "";
    } else if (Array.isArray(itemsContainer.children)) {
      itemsContainer.children = [];
    }

    function addItem(item) {
      if (!item) return;
      if (typeof itemsContainer.appendChild === "function") {
        itemsContainer.appendChild(item);
      } else if (Array.isArray(itemsContainer.children)) {
        itemsContainer.children.push(item);
      }
    }

    function addDivider() {
      const divider = document.createElement("div");
      divider.className = "jk-dropdown-divider";
      addItem(divider);
    }

    if (!authed) {
      addItem(createJkMenuItem("🔑", "Sign In", "sign-in", "primary"));
      addItem(createJkMenuItem("🔧", "Join as a Worker", "join-worker"));
      addItem(createJkMenuItem("👤", "Create Customer Account", "create-customer"));
    } else if (role === "admin") {
      addItem(createJkMenuItem("🛡️", "Platform Administration", "admin-dashboard", "highlight"));
      addItem(createJkMenuItem("👤", "Profile", "profile"));
      addDivider();
      addItem(createJkMenuItem("🚪", "Sign Out", "sign-out", "danger"));
    } else if (role === "worker") {
      addItem(createJkMenuItem("👤", "Profile", "profile"));
      addItem(createJkMenuItem("✏️", "Edit Profile", "edit-profile"));
      addItem(createJkMenuItem("🛠️", "Worker Dashboard", "worker-dashboard", "highlight"));
      addItem(createJkMenuItem("📋", "My Requests", "my-requests"));
      addDivider();
      addItem(createJkMenuItem("🚪", "Sign Out", "sign-out", "danger"));
    } else {
      // Customer
      addItem(createJkMenuItem("👤", "Profile", "profile"));
      addItem(createJkMenuItem("✏️", "Edit Profile", "edit-profile"));
      addItem(createJkMenuItem("📋", "My Requests", "my-requests"));
      addDivider();
      addItem(createJkMenuItem("🚪", "Sign Out", "sign-out", "danger"));
    }
  } catch (_) {
    // Non-blocking in headless/testing environments with partial mock DOM
  }
}

/**
 * Handles action triggers from the top-right JK menu.
 */
export function handleJkMenuAction(action) {
  const dropdown = document.getElementById("jkDropdownMenu");
  const menuBtn = document.getElementById("jkMenuButton");
  if (dropdown) dropdown.hidden = true;
  if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");

  if (action === "admin-dashboard") {
    redirectToAdminPortal();
  } else if (action === "sign-in") {
    showSignIn();
    openModal("authModal");
  } else if (action === "join-worker") {
    showWorkerRegister();
    openModal("authModal");
  } else if (action === "create-customer") {
    showCustomerRegister();
    openModal("authModal");
  } else if (action === "profile") {
    showAccountView();
    openModal("authModal");
  } else if (action === "edit-profile") {
    const role = getUserRole();
    if (role === "worker") {
      openProfileEditor("account");
      openModal("workerProfileEditModal");
    } else {
      openCustomerProfileEditor();
      openModal("customerProfileEditModal");
    }
  } else if (action === "worker-dashboard") {
    openModal("authModal");
    openWorkerDashboard();
  } else if (action === "my-requests") {
    const role = getUserRole();
    if (role === "worker") {
      openModal("authModal");
      openWorkerDashboard();
    } else {
      openCustomerRequests();
    }
  } else if (action === "sign-out") {
    signOutUser();
  }
}

/**
 * Synchronizes header navigation and account buttons.
 */
export function updateAccountControls() {
  if (typeof document === "undefined") return;
  const continueButton = document.getElementById("authContinue");
  const accountButton = document.getElementById("authAccount");
  const dashboardButton = document.getElementById("workerDashboardButton");
  const user = getCurrentUser();
  const role = getUserRole();
  const worker = user?.role === "worker" && user.workerId ? getWorkerById(user.workerId) : null;

  if (continueButton) continueButton.hidden = isAuthenticated();
  if (accountButton) {
    accountButton.hidden = !isAuthenticated();
    setTextContent(accountButton, "Account");
    accountButton.setAttribute(
      "aria-label",
      user ? `${worker?.name || user.name} account` : "Account"
    );
  }
  if (dashboardButton) dashboardButton.hidden = role !== "worker";
  updateJkMenu();
  try {
    updateRoleBasedHome();
  } catch (_) {}
}

/**
 * Sets up show/hide toggle for password fields.
 */
function setupPasswordToggles() {
  document.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-toggle-password");
      const input = document.getElementById(targetId);
      if (!input) return;
      const isPassword = input.type === "password";
      input.type = isPassword ? "text" : "password";
      btn.textContent = isPassword ? "Hide" : "Show";
      btn.setAttribute("aria-label", isPassword ? "Hide password" : "Show password");
    });
  });
}

/**
 * Displays signed out panels in auth modal. Defaults to the clean entry screen.
 */
export function showSignedOutView(preserveActiveTab = true) {
  if (typeof document === "undefined") return;
  const modal = document.querySelector("#authModal .modal");
  if (modal) {
    modal.classList.remove("worker-dashboard-open");
    modal.setAttribute("aria-labelledby", "authModalTitle");
  }
  stopWorkerDashboardSubscription();
  const signedOutView = document.getElementById("authSignedOutView");
  const accountView = document.getElementById("authAccountView");
  const dashboardView = document.getElementById("workerDashboardView");
  if (signedOutView) signedOutView.hidden = false;
  if (accountView) accountView.hidden = true;
  if (dashboardView) dashboardView.hidden = true;

  if (
    preserveActiveTab &&
    (activeAuthTab === "signin" || activeAuthTab === "customer-register" || activeAuthTab === "worker-register" || activeAuthTab === "password-reset")
  ) {
    switchAuthTab(activeAuthTab);
  } else {
    showAuthEntry();
  }
}

/**
 * Sets feedback message inside authenticated profile view.
 */
export function setAccountFeedback(message, isError = false) {
  if (typeof document === "undefined") return;
  const errorEl = document.getElementById("authAccountFeedback");
  const successEl = document.getElementById("authAccountSuccessFeedback");

  if (isError) {
    if (errorEl) {
      setTextContent(errorEl, message);
      errorEl.hidden = !message;
    }
    if (successEl) successEl.hidden = true;
  } else {
    if (successEl) {
      setTextContent(successEl, message);
      successEl.hidden = !message;
    }
    if (errorEl) errorEl.hidden = true;
  }
}

/**
 * Displays authenticated account view in auth modal.
 */
export function showAccountView(preserveFeedback = false) {
  if (typeof document === "undefined") return;
  const user = getCurrentUser();
  if (!user) {
    showSignedOutView(false);
    return;
  }

  if (!preserveFeedback) {
    setAccountFeedback("", false);
  }

  activeAuthTab = "account";
  syncAuthHash("account");

  const modal = document.querySelector("#authModal .modal");
  if (modal) {
    modal.classList.remove("worker-dashboard-open");
    modal.setAttribute("aria-labelledby", "authAccountTitle");
  }

  stopWorkerDashboardSubscription();
  const signedOutView = document.getElementById("authSignedOutView");
  const accountView = document.getElementById("authAccountView");
  const dashboardView = document.getElementById("workerDashboardView");
  if (signedOutView) signedOutView.hidden = true;
  if (accountView) accountView.hidden = false;
  if (dashboardView) dashboardView.hidden = true;

  const worker = user.role === "worker" && user.workerId ? getWorkerById(user.workerId) : null;
  const displayName = worker?.name || user.name || "User";
  setTextContent(document.getElementById("authUserName"), displayName);

  // Avatar initials
  const avatarEl = document.getElementById("authAccountAvatar");
  if (avatarEl) {
    const initials = worker?.initials || (displayName ? displayName.slice(0, 2).toUpperCase() : "JK");
    setTextContent(avatarEl, initials);
  }

  // Email display
  const emailEl = document.getElementById("authUserEmail");
  if (emailEl) {
    if (user.email) {
      setTextContent(emailEl, user.email);
      emailEl.hidden = false;
    } else {
      setTextContent(emailEl, "(Managed preview account)");
      emailEl.hidden = false;
    }
  }

  // Phone display
  const phoneEl = document.getElementById("authUserPhone");
  if (phoneEl) {
    setTextContent(phoneEl, user.phone || "Not provided");
  }

  // District display
  const districtEl = document.getElementById("authUserDistrict");
  if (districtEl) {
    setTextContent(districtEl, user.district || "Jammu & Kashmir");
  }

  // Worker-only fields
  const isWrk = user.role === "worker";
  const sField = document.getElementById("authWorkerServiceField");
  const eField = document.getElementById("authWorkerExperienceField");
  const aField = document.getElementById("authWorkerAvailabilityField");
  const rField = document.getElementById("authWorkerRatingField");

  if (sField) {
    sField.hidden = !isWrk;
    if (isWrk) setTextContent(document.getElementById("authWorkerServiceValue"), user.service || worker?.service || "Technician");
  }
  if (eField) {
    eField.hidden = !isWrk;
    if (isWrk) setTextContent(document.getElementById("authWorkerExperienceValue"), user.experience || worker?.experience || "N/A");
  }
  if (aField) {
    aField.hidden = !isWrk;
    if (isWrk) setTextContent(document.getElementById("authWorkerAvailabilityValue"), user.availability || worker?.availability || "Available");
  }
  if (rField) {
    rField.hidden = !isWrk;
    if (isWrk) {
      const uid = user.firebaseUid || user.uid || user.id;
      const agg = calculateWorkerRating(getReviewsForWorker(uid));
      const storedVwCount = typeof worker?.verifiedWorkCount === "number"
        ? worker.verifiedWorkCount
        : (typeof worker?.reviewCount === "number" ? worker.reviewCount : 0);
      const storedUvCount = typeof worker?.unverifiedCount === "number" && worker.unverifiedCount > 0 ? worker.unverifiedCount : 0;
      const storedRating = Number(worker?.verifiedWorkAverage ?? worker?.rating);
      let ratingLabel = "New Worker · No ratings yet";
      if (agg.verifiedWorkCount > 0) {
        const vwStr = `${agg.average.toFixed(1)} ★ (${agg.verifiedWorkCount} Verified Work)`;
        ratingLabel = agg.unverifiedCount > 0 ? `${vwStr} · ${agg.unverifiedCount} Unverified` : vwStr;
      } else if (agg.unverifiedCount > 0) {
        ratingLabel = `New Worker · No verified ratings yet (${agg.unverifiedCount} Unverified)`;
      } else if (storedVwCount > 0 && !Number.isNaN(storedRating) && storedRating >= 1 && storedRating <= 5) {
        const vwStr = `${storedRating.toFixed(1)} ★ (${storedVwCount} Verified Work)`;
        ratingLabel = storedUvCount > 0 ? `${vwStr} · ${storedUvCount} Unverified` : vwStr;
      } else if (storedUvCount > 0) {
        ratingLabel = `New Worker · No verified ratings yet (${storedUvCount} Unverified)`;
      }
      setTextContent(document.getElementById("authWorkerRatingValue"), ratingLabel);
    }
  }

  // Role chip
  let roleLabel = "Worker Account";
  if (user.role === "customer") {
    roleLabel = "Customer Account";
  } else if (user.role === "admin") {
    roleLabel = "Platform Administrator";
  }
  setTextContent(document.getElementById("authUserRole"), roleLabel);

  // Email verification badge and notice (unobtrusive reminder for customer, required for worker)
  const verifiedBadge = document.getElementById("authEmailVerifiedBadge");
  const verificationNotice = document.getElementById("authEmailVerificationNotice");
  const dismissNoticeBtn = document.getElementById("authDismissVerificationNotice");
  const verificationPrompt = document.getElementById("authVerificationPrompt");

  if (verifiedBadge) {
    if (user.emailVerified) {
      setTextContent(verifiedBadge, "✓ Email Verified");
      verifiedBadge.className = "auth-verification-badge verified";
      verifiedBadge.hidden = false;
      if (verificationNotice) verificationNotice.hidden = true;
    } else if (user.role === "customer") {
      if (user.authProvider === "firebase") {
        // Customer (Firebase Auth): email verification is required before submitting service requests
        setTextContent(verifiedBadge, "Email Unverified");
        verifiedBadge.className = "auth-verification-badge unverified";
        verifiedBadge.hidden = false;
        if (verificationNotice) {
          verificationNotice.hidden = false;
          verificationNotice.classList.remove("auth-verification-notice-subtle");
          if (verificationPrompt) {
            setTextContent(
              verificationPrompt,
              "Your email address is not yet verified. Please check your inbox and verify your email before submitting service requests."
            );
          }
          if (dismissNoticeBtn) dismissNoticeBtn.hidden = true;
        }
      } else {
        // Session/demo fallback customer
        verifiedBadge.hidden = true;
        if (verificationNotice) {
          if (customerVerificationDismissed) {
            verificationNotice.hidden = true;
          } else {
            verificationNotice.hidden = false;
            verificationNotice.classList.add("auth-verification-notice-subtle");
            if (verificationPrompt) {
              setTextContent(verificationPrompt, "Verify your email to help secure your account and recover password if needed.");
            }
            if (dismissNoticeBtn) dismissNoticeBtn.hidden = false;
          }
        }
      }
    } else if (user.role === "worker") {
      // Worker: email verification is required
      setTextContent(verifiedBadge, "Email Unverified");
      verifiedBadge.className = "auth-verification-badge unverified";
      verifiedBadge.hidden = false;
      if (verificationNotice) {
        verificationNotice.hidden = false;
        verificationNotice.classList.remove("auth-verification-notice-subtle");
        if (verificationPrompt) {
          setTextContent(verificationPrompt, "Your email address is not yet verified. Please verify your email before accepting service requests or updating your profile.");
        }
        if (dismissNoticeBtn) dismissNoticeBtn.hidden = true;
      }
    } else {
      verifiedBadge.hidden = true;
      if (verificationNotice) verificationNotice.hidden = true;
    }
  }

  // Official JKFixHub verification badge (Worker or Manually Verified Customer)
  const workerStatusBadge = document.getElementById("authWorkerStatusBadge");
  if (workerStatusBadge) {
    if (user.role === "worker") {
      if (isWorkerOfficiallyVerified(user)) {
        workerStatusBadge.replaceChildren(createVerifiedWorkerBadge({ fullName: true }));
        workerStatusBadge.className = "auth-official-badge-slot";
      } else {
        setTextContent(workerStatusBadge, "Pending Verification");
        workerStatusBadge.className = "auth-worker-badge pending";
      }
      workerStatusBadge.hidden = false;
    } else if (user.role === "customer" && isCustomerOfficiallyVerified(user)) {
      workerStatusBadge.replaceChildren(createVerifiedCustomerBadge({ fullName: true }));
      workerStatusBadge.className = "auth-official-badge-slot";
      workerStatusBadge.hidden = false;
    } else {
      workerStatusBadge.replaceChildren();
      workerStatusBadge.hidden = true;
    }
  }

  // Dashboard buttons
  const workerBtn = document.getElementById("openWorkerDashboard");
  if (workerBtn) workerBtn.hidden = user.role !== "worker";
  const adminBtn = document.getElementById("openAdminDashboardBtn");
  if (adminBtn) adminBtn.hidden = user.role !== "admin";
  const editProfileBtn = document.getElementById("authEditProfileBtn");
  if (editProfileBtn) editProfileBtn.hidden = user.role === "admin";
}

/**
 * Opens customer profile editor modal and pre-fills current customer data.
 */
export function openCustomerProfileEditor() {
  if (typeof document === "undefined") return;
  const user = getCurrentUser();
  if (!user || user.role !== "customer") return;

  const form = document.getElementById("customerProfileEditForm");
  if (!form) return;
  form.reset();

  const nameInput = document.getElementById("editCustomerName");
  const emailInput = document.getElementById("editCustomerEmail");
  const phoneInput = document.getElementById("editCustomerPhone");
  const districtSelect = document.getElementById("editCustomerDistrict");
  const feedback = document.getElementById("customerProfileEditFeedback");
  const successFeedback = document.getElementById("customerProfileEditSuccessFeedback");

  if (feedback) {
    feedback.hidden = true;
    setTextContent(feedback, "");
  }
  if (successFeedback) {
    successFeedback.hidden = true;
    setTextContent(successFeedback, "");
  }
  form.querySelectorAll(".request-error").forEach((el) => {
    el.hidden = true;
    setTextContent(el, "");
  });

  if (nameInput) nameInput.value = user.name || "";
  if (emailInput) emailInput.value = user.email || "";
  if (phoneInput) phoneInput.value = user.phone || "";
  if (districtSelect && user.district) districtSelect.value = user.district;

  closeModal("authModal");
  openModal("customerProfileEditModal");
}

/**
 * Validates, saves, and syncs updated customer profile data.
 * Updates Firebase Auth (email verification/update, displayName),
 * Cloud Firestore /users/{uid}, and local state.
 * Never displays success if save fails.
 */
export async function saveCustomerProfile({ name, email, phone, district }) {
  const form = document.getElementById("customerProfileEditForm");
  const feedback = document.getElementById("customerProfileEditFeedback");
  const successFeedback = document.getElementById("customerProfileEditSuccessFeedback");

  function setFeedback(msg, isErr = true) {
    if (feedback && isErr) {
      setTextContent(feedback, msg);
      feedback.hidden = !msg;
    }
    if (successFeedback && !isErr) {
      setTextContent(successFeedback, msg);
      successFeedback.hidden = !msg;
    }
    if (isErr && successFeedback) successFeedback.hidden = true;
    if (!isErr && feedback) feedback.hidden = true;
  }

  setFeedback("", true);
  if (form) {
    form.querySelectorAll(".request-error").forEach((el) => {
      el.hidden = true;
      setTextContent(el, "");
    });
  }

  const user = getCurrentUser();
  if (!user || user.role !== "customer") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    setFeedback("Only signed-in customers can edit customer profiles.", true);
    return { success: false, error: "Unauthorized" };
  }

  const isNameValid = validatePersonName(name);
  if (!isNameValid) {
    setFieldError("editCustomerName", "editCustomerNameError", getSafeErrorMessage("invalidName"));
    return { success: false, error: getSafeErrorMessage("invalidName") };
  }

  const isEmailValid = validateEmail(email);
  if (!isEmailValid) {
    setFieldError("editCustomerEmail", "editCustomerEmailError", getSafeErrorMessage("invalidEmail"));
    return { success: false, error: getSafeErrorMessage("invalidEmail") };
  }

  let trimmedPhone = null;
  const rawPhone = (typeof phone === "string" ? phone : "").trim();
  if (rawPhone) {
    const normalizedPhone = normalizePhoneNumber(rawPhone);
    if (!normalizedPhone) {
      setFieldError("editCustomerPhone", "editCustomerPhoneError", "Please enter a valid 10-digit mobile number.");
      return { success: false, error: "Please enter a valid 10-digit mobile number." };
    }
    trimmedPhone = normalizedPhone;
  }

  if (!district || !ALLOWED_DISTRICTS.includes(district)) {
    setFieldError("editCustomerDistrict", "editCustomerDistrictError", getSafeErrorMessage("invalidDistrict"));
    return { success: false, error: getSafeErrorMessage("invalidDistrict") };
  }

  const trimmedName = name.trim();
  const trimmedEmail = email.trim();

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const errorMsg = "Network connection error. Please check your internet connection and try again.";
    setFeedback(errorMsg, true);
    return { success: false, error: errorMsg };
  }

  const submitBtn = typeof document !== "undefined" ? document.getElementById("saveCustomerProfileBtn") : null;
  const restoreBtn = setButtonLoading(submitBtn, "Saving changes...");
  setFeedback("Saving your profile changes...", false);

  try {
    // If Firebase-authenticated user
    if (user.authProvider === "firebase" && user.id) {
      try {
        const { auth } = await initializeFirebaseClient();
        const methods = await getFirebaseAuthMethods();

        // Check if email changed
        if (auth?.currentUser && trimmedEmail !== user.email) {
          try {
            if (typeof methods?.verifyBeforeUpdateEmail === "function") {
              await methods.verifyBeforeUpdateEmail(auth.currentUser, trimmedEmail);
            } else if (typeof methods?.updateEmail === "function") {
              await methods.updateEmail(auth.currentUser, trimmedEmail);
            }
          } catch (emailErr) {
            recordSecurityEvent("EMAIL_UPDATE_ERROR", "customer");
            let safeMsg = "Failed to update email address.";
            if (emailErr.code === "auth/requires-recent-login") {
              safeMsg = "Updating your email requires recent authentication. Please sign out and sign in again before changing your email.";
            } else if (emailErr.code === "auth/email-already-in-use") {
              safeMsg = "That email address is already in use by another account.";
            } else if (emailErr.code === "auth/invalid-email") {
              safeMsg = "The email address format is invalid.";
            }
            setFeedback(safeMsg, true);
            return { success: false, error: safeMsg };
          }
        }

        // Update displayName
        if (auth?.currentUser && typeof methods?.updateProfile === "function" && trimmedName !== user.name) {
          try {
            await methods.updateProfile(auth.currentUser, { displayName: trimmedName });
          } catch (nameErr) {
            console.warn("[JKFixHub Auth] updateProfile notice:", nameErr?.message || nameErr);
          }
        }

        // Sync Firestore /users/{uid}
        try {
          const { db } = await initializeFirestoreClient();
          const firestoreMethods = await getFirestoreMethods();
          if (db && firestoreMethods && typeof firestoreMethods.updateDoc === "function") {
            const userDocRef = firestoreMethods.doc(db, "users", user.id);
            await firestoreMethods.updateDoc(userDocRef, {
              name: trimmedName,
              email: trimmedEmail,
              phone: trimmedPhone,
              district,
              updatedAt: new Date().toISOString()
            });
          }
        } catch (firestoreErr) {
          console.warn("[JKFixHub Auth] Firestore user profile sync error:", firestoreErr?.message || firestoreErr);
          setFeedback("Failed to update profile in database.", true);
          return { success: false, error: "Database update failed." };
        }

        // Update state (strictly preserve admin-controlled customerVerification)
        saveApplicationProfile(user.id, {
          role: "customer",
          name: trimmedName,
          email: trimmedEmail,
          phone: trimmedPhone,
          district,
          emailVerified: user.emailVerified,
          isVerified: Boolean(user.isVerified),
          customerVerification: user.customerVerification || null,
          authProvider: "firebase",
          createdAt: user.createdAt
        });

        setCurrentUser({
          ...user,
          name: trimmedName,
          email: trimmedEmail,
          phone: trimmedPhone,
          district
        });

        recordSecurityEvent("PROFILE_UPDATED", "customer");
        updateAccountControls();
        closeModal("customerProfileEditModal");
        showAccountView(true);
        setAccountFeedback("Profile updated successfully!", false);
        openModal("authModal");
        return { success: true };
      } catch (err) {
        recordSecurityEvent("FIREBASE_AUTH_ERROR", "customer");
        const safeMessage = mapFirebaseAuthError(err);
        setFeedback(safeMessage, true);
        return { success: false, error: safeMessage };
      }
    }

    // Session / Demo mode fallback
    saveApplicationProfile(user.id, {
      role: "customer",
      name: trimmedName,
      email: trimmedEmail,
      phone: trimmedPhone,
      district,
      emailVerified: Boolean(user.emailVerified),
      isVerified: Boolean(user.isVerified),
      customerVerification: user.customerVerification || null,
      authProvider: user.authProvider || "demo",
      createdAt: user.createdAt || new Date().toISOString()
    });

    setCurrentUser({
      ...user,
      name: trimmedName,
      email: trimmedEmail,
      phone: trimmedPhone,
      district
    });

    recordSecurityEvent("PROFILE_UPDATED", "customer");
    updateAccountControls();
    closeModal("customerProfileEditModal");
    showAccountView(true);
    setAccountFeedback("Profile updated successfully!", false);
    openModal("authModal");
    return { success: true };
  } finally {
    restoreBtn();
  }
}

/**
 * Displays a transient toast message on the UI.
 *
 * @param {string} message
 */
export function showAppToast(message) {
  if (typeof document === "undefined") return;
  const toast = document.createElement("div");
  toast.className = "toast";
  setTextContent(toast, message);
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

/**
 * Re-authenticates the currently signed-in user with their current password.
 * Required for sensitive security operations like account deletion.
 *
 * Security Principles:
 * 1. Password presence validation before network execution.
 * 2. Password is never logged, printed, or persisted in storage.
 * 3. Safely maps Firebase Auth error codes without exposing backend internals.
 *
 * @param {string} password
 * @returns {Promise<{ success: boolean, error?: string, code?: string }>}
 */
export async function reauthenticateCurrentUser(password) {
  if (!password || typeof password !== "string" || password.trim().length === 0) {
    return {
      success: false,
      error: "Please enter your current password to confirm account deletion."
    };
  }

  const user = getCurrentUser();
  if (!user) {
    return {
      success: false,
      error: "No active user session found. Please sign in again."
    };
  }

  if (user.authProvider === "demo" || (typeof user.id === "string" && user.id.startsWith("demo-"))) {
    return {
      success: false,
      error: "Demo accounts cannot be deleted via Cloud Functions."
    };
  }

  let auth = getFirebaseAuth();
  if (!auth && isFirebaseConfigured()) {
    const client = await initializeFirebaseClient();
    auth = client?.auth;
  }

  const currentUser = auth?.currentUser;
  if (!currentUser || !currentUser.email) {
    return {
      success: false,
      error: "Authentication session not found. Please sign in again."
    };
  }

  if (
    Array.isArray(currentUser.providerData) &&
    currentUser.providerData.length > 0 &&
    !currentUser.providerData.some((p) => p && p.providerId === "password")
  ) {
    return {
      success: false,
      error: "Password re-authentication is not supported for this account type. Please contact support to manage account deletion."
    };
  }

  const methods = await getFirebaseAuthMethods();
  if (!methods) {
    return {
      success: false,
      error: "Authentication service unavailable. Please check your connection."
    };
  }

  try {
    let credential = null;
    if (methods.EmailAuthProvider && typeof methods.EmailAuthProvider.credential === "function") {
      credential = methods.EmailAuthProvider.credential(currentUser.email, password);
    } else if (typeof methods.getAuthCredential === "function") {
      credential = methods.getAuthCredential(currentUser.email, password);
    } else {
      credential = { email: currentUser.email, password, providerId: "password" };
    }

    if (typeof methods.reauthenticateWithCredential === "function") {
      await methods.reauthenticateWithCredential(currentUser, credential);
    } else if (typeof currentUser.reauthenticateWithCredential === "function") {
      await currentUser.reauthenticateWithCredential(credential);
    } else if (typeof methods.signInWithEmailAndPassword === "function") {
      await methods.signInWithEmailAndPassword(auth, currentUser.email, password);
    }

    try {
      if (typeof methods.getIdToken === "function") {
        await methods.getIdToken(currentUser, true);
      } else if (typeof currentUser.getIdToken === "function") {
        await currentUser.getIdToken(true);
      }
    } catch (_) {}

    return { success: true };
  } catch (error) {
    const code = error?.code || "";
    let safeError = "Authentication failed. Please verify your password and retry.";

    if (
      code === "auth/wrong-password" ||
      code === "auth/invalid-credential" ||
      code === "auth/invalid-login-credentials"
    ) {
      safeError = "Incorrect password. Please enter your current account password.";
    } else if (code === "auth/too-many-requests") {
      safeError = "Too many failed attempts. Please wait a few moments before trying again.";
    } else if (code === "auth/user-mismatch") {
      safeError = "Credential mismatch. Please sign in again.";
    } else if (code === "auth/user-not-found") {
      safeError = "Account not found. Please sign in again.";
    } else if (code === "auth/network-request-failed") {
      safeError = "Network error. Please check your internet connection.";
    }

    return {
      success: false,
      error: safeError,
      code
    };
  }
}

const ACCOUNT_DELETION_SUPPORT_EMAIL = "jkfixhub@gmail.com";

function setAccountDeletionFeedback(msg, isErr = false) {
  if (typeof document === "undefined") return;
  const feedbackEl = document.getElementById("accountDeletionFeedback");
  if (!feedbackEl) return;
  setTextContent(feedbackEl, msg || "");
  feedbackEl.hidden = !msg;
  if (isErr) {
    feedbackEl.classList.remove("auth-success-feedback");
    feedbackEl.classList.add("auth-feedback");
  } else {
    feedbackEl.classList.remove("auth-feedback");
    feedbackEl.classList.add("auth-success-feedback");
  }
}

/**
 * Builds pre-filled support email metadata for Spark-compatible manual account deletion requests.
 *
 * @param {object} user
 * @param {string} [reason=""]
 * @returns {{ recipient: string, subject: string, body: string, mailtoHref: string }}
 */
export function buildAccountDeletionMailtoDetails(user, reason = "") {
  const safeUser = user && typeof user === "object" ? user : {};
  const roleLabel = safeUser.role === "worker" ? "Worker" : (safeUser.role === "admin" ? "Admin" : "Customer");
  const accountEmail = (safeUser.email || "").trim() || "Not provided";
  const accountName = (safeUser.name || "").trim() || "Not provided";
  const accountUid = safeUser.firebaseUid || safeUser.id || "Unknown";
  const district = (safeUser.district || "").trim() || "Not specified";
  const cleanReason = typeof reason === "string" ? reason.trim().slice(0, 300) : "";

  const subject = `[JK FixHub] Account Deletion Request (${roleLabel} - ${accountEmail})`;
  const bodyLines = [
    "Hello JK FixHub Administration Team,",
    "",
    "Please permanently delete my JK FixHub account after verifying that I have no active (Pending or Accepted) service requests.",
    "",
    "Account Details:",
    `- Role: ${roleLabel}`,
    `- Name: ${accountName}`,
    `- Registered Email: ${accountEmail}`,
    `- Account ID: ${accountUid}`,
    `- District: ${district}`
  ];
  if (cleanReason) {
    bodyLines.push(`- Notes / Reason: ${cleanReason}`);
  }
  bodyLines.push(
    "",
    "I understand that deletion requests are processed manually within 24-48 hours, and that safety/compliance records are preserved in anonymized form."
  );

  const body = bodyLines.join("\n");
  const mailtoHref = `mailto:${ACCOUNT_DELETION_SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  return {
    recipient: ACCOUNT_DELETION_SUPPORT_EMAIL,
    subject,
    body,
    mailtoHref
  };
}

/**
 * Synchronizes the mailto link in #accountDeletionModal with the active user and optional reason.
 */
export function syncAccountDeletionMailtoLink() {
  if (typeof document === "undefined") return null;
  const user = getCurrentUser();
  const reasonEl = document.getElementById("deleteAccountReason");
  const mailtoLink = document.getElementById("mailtoDeletionRequestLink");
  const details = buildAccountDeletionMailtoDetails(user, reasonEl?.value || "");
  if (mailtoLink) {
    mailtoLink.setAttribute("href", details.mailtoHref);
  }
  return details;
}

/**
 * Copies pre-formatted deletion request details to the clipboard as a fallback when no mail app opens.
 */
export async function copyAccountDeletionRequestDetails() {
  const details = syncAccountDeletionMailtoLink();
  if (!details) return false;
  const formattedText = `To: ${details.recipient}\nSubject: ${details.subject}\n\n${details.body}`;

  let copied = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(formattedText);
      copied = true;
    }
  } catch (_) {}

  if (!copied && typeof document !== "undefined") {
    try {
      const temp = document.createElement("textarea");
      temp.value = formattedText;
      temp.setAttribute("readonly", "");
      temp.style.position = "fixed";
      temp.style.left = "-9999px";
      document.body.appendChild(temp);
      temp.select();
      copied = Boolean(document.execCommand?.("copy"));
      document.body.removeChild(temp);
    } catch (_) {}
  }

  if (copied) {
    setAccountDeletionFeedback(
      `✓ Request details copied! Send them from your registered email to ${ACCOUNT_DELETION_SUPPORT_EMAIL}. Our team typically processes requests within 24–48 hours.`,
      false
    );
  } else {
    const userEmail = getCurrentUser()?.email;
    const userEmailNote = userEmail ? ` (${userEmail})` : "";
    setAccountDeletionFeedback(
      `Could not copy automatically. Please email ${ACCOUNT_DELETION_SUPPORT_EMAIL} from your registered email${userEmailNote} with your account email and ID.`,
      true
    );
  }
  return copied;
}

/**
 * Opens account deletion modal and populates the manual deletion request details.
 */
export function openAccountDeletionModal() {
  if (typeof document === "undefined") return;
  const user = getCurrentUser();
  if (!user) return;

  const emailField = document.getElementById("deleteAccountUserEmail");
  if (emailField) {
    emailField.value = user.email || "";
  }

  const reasonField = document.getElementById("deleteAccountReason");
  if (reasonField) {
    reasonField.value = "";
  }

  setAccountDeletionFeedback("", false);
  syncAccountDeletionMailtoLink();

  closeModal("customerProfileEditModal");
  closeModal("workerProfileEditModal");
  openModal("accountDeletionModal");
}

/**
 * Initializes Firebase Auth state observer and DOM listeners.
 */
export function initializeAuth() {
  const modal = document.getElementById("authModal");
  if (!modal || initialized) return;
  initialized = true;

  updateAccountControls();
  setupPasswordToggles();

  // Form Submissions
  const signInForm = document.getElementById("authSignInForm");
  if (signInForm) {
    signInForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isSigningIn) return;
      const email = document.getElementById("authSignInEmail")?.value || "";
      const password = document.getElementById("authSignInPassword")?.value || "";
      await signInUser({ email, password });
    });
  }

  const customerRegisterForm = document.getElementById("authCustomerRegisterForm");
  if (customerRegisterForm) {
    customerRegisterForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("authCustomerName")?.value || "";
      const email = document.getElementById("authCustomerEmail")?.value || "";
      const phone = document.getElementById("authCustomerPhone")?.value || "";
      const district = document.getElementById("authCustomerDistrict")?.value || "";
      const password = document.getElementById("authCustomerPassword")?.value || "";
      const confirmPassword = document.getElementById("authCustomerConfirmPassword")?.value || null;
      await registerCustomer({ name, email, phone, district, password, confirmPassword });
    });
  }

  const togglePhoneBtn = document.getElementById("authCustomerTogglePhoneBtn");
  const phoneContainer = document.getElementById("authCustomerPhoneContainer");
  if (togglePhoneBtn && phoneContainer) {
    togglePhoneBtn.addEventListener("click", () => {
      phoneContainer.hidden = false;
      togglePhoneBtn.hidden = true;
      document.getElementById("authCustomerPhone")?.focus();
    });
  }

  const dismissVerificationNoticeBtn = document.getElementById("authDismissVerificationNotice");
  if (dismissVerificationNoticeBtn) {
    dismissVerificationNoticeBtn.addEventListener("click", () => {
      dismissCustomerVerificationReminder();
    });
  }

  // Silently re-check Firebase email verification when an unverified user returns to the tab
  if (typeof window !== "undefined") {
    let lastFocusVerificationCheckAt = 0;
    window.addEventListener("focus", () => {
      const user = getCurrentUser();
      if (!user || user.authProvider !== "firebase" || user.emailVerified) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastFocusVerificationCheckAt < 5000) return;
      lastFocusVerificationCheckAt = now;
      refreshUserVerificationStatus({ silent: true }).catch(() => {});
    });
  }

  const workerRegisterForm = document.getElementById("authWorkerRegisterForm");
  if (workerRegisterForm) {
    const authExpSelect = document.getElementById("authWorkerExperience");
    const authCustomExpWrap = document.getElementById("authWorkerCustomExpWrap");
    const authCustomExpInput = document.getElementById("authWorkerCustomExpInput");
    const authCustomExpUnit = document.getElementById("authWorkerCustomExpUnit");

    if (authExpSelect) {
      authExpSelect.addEventListener("change", () => {
        const isCustom = authExpSelect.value === "custom";
        if (authCustomExpWrap) authCustomExpWrap.hidden = !isCustom;
        if (isCustom && authCustomExpInput) authCustomExpInput.focus();
      });
    }

    if (authCustomExpInput) {
      authCustomExpInput.addEventListener("input", () => {
        const raw = parseInt(authCustomExpInput.value, 10);
        if (authCustomExpUnit) {
          authCustomExpUnit.textContent = raw === 1 ? "year" : "years";
        }
      });
    }

    const authRateSelect = document.getElementById("authWorkerStartingRateType");
    const authRateWrap = document.getElementById("authWorkerStartingRateAmountWrap");
    const authRateInput = document.getElementById("authWorkerStartingRateAmount");
    if (authRateSelect && authRateWrap) {
      authRateSelect.addEventListener("change", () => {
        const needsAmount = ["visit_fee", "starting_at"].includes(authRateSelect.value);
        authRateWrap.hidden = !needsAmount;
        if (authRateInput) {
          authRateInput.max = authRateSelect.value === "visit_fee" ? "5000" : "50000";
          if (!needsAmount) authRateInput.value = "";
        }
      });
    }

    workerRegisterForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("authWorkerName")?.value || "";
      const email = document.getElementById("authWorkerEmail")?.value || "";
      const phone = document.getElementById("authWorkerPhone")?.value || "";
      const district = document.getElementById("authWorkerDistrict")?.value || "";
      const service = document.getElementById("authWorkerService")?.value || "";
      
      let experience = "";
      if (authExpSelect?.value === "custom") {
        const val = authCustomExpInput?.value ? parseInt(authCustomExpInput.value.trim(), 10) : NaN;
        if (!isNaN(val) && val >= 1 && val <= 70) {
          experience = `${val} ${val === 1 ? "year" : "years"}`;
        } else {
          setFieldError("authWorkerExperience", "authWorkerExperienceError", "Please enter a valid number of years (1–70).");
          authCustomExpInput?.focus();
          return;
        }
      } else if (authExpSelect?.value) {
        experience = authExpSelect.value;
      } else {
        setFieldError("authWorkerExperience", "authWorkerExperienceError", "Please select your years of experience.");
        authExpSelect?.focus();
        return;
      }

      const availability = document.getElementById("authWorkerAvailability")?.value || "Available";
      const startingRateType = document.getElementById("authWorkerStartingRateType")?.value || "none";
      const startingRateAmountRaw = document.getElementById("authWorkerStartingRateAmount")?.value ?? "";
      const startingRateAmount = ["visit_fee", "starting_at"].includes(startingRateType)
        ? startingRateAmountRaw.trim()
        : null;
      const password = document.getElementById("authWorkerPassword")?.value || "";
      const confirmPassword = document.getElementById("authWorkerConfirmPassword")?.value || "";
      await registerWorker({
        name,
        email,
        phone,
        district,
        service,
        experience,
        availability,
        startingRateType,
        startingRateAmount,
        password,
        confirmPassword
      });
    });
  }

  const customerProfileEditForm = document.getElementById("customerProfileEditForm");
  if (customerProfileEditForm) {
    customerProfileEditForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("editCustomerName")?.value || "";
      const email = document.getElementById("editCustomerEmail")?.value || "";
      const phone = document.getElementById("editCustomerPhone")?.value || "";
      const district = document.getElementById("editCustomerDistrict")?.value || "";
      await saveCustomerProfile({ name, email, phone, district });
    });
  }

  const passwordResetForm = document.getElementById("authPasswordResetForm");
  if (passwordResetForm) {
    passwordResetForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("authPasswordResetEmail")?.value || "";
      await handlePasswordResetSubmit(email);
    });
  }

  // Capture-phase auth gating for actions requiring an authenticated account
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest("[data-request-worker]")) {
      if (!isAuthenticated()) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        closeModal("profileModal");
        showSignedOutView();
        openModal("authModal");
      }
    }
  }, true);

  // Delegated Click Handlers
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // Entry view options
    if (target.closest("#authEntrySignInBtn")) {
      showSignIn();
    } else if (target.closest("#authEntryCustomerRegisterBtn")) {
      showCustomerRegister();
    } else if (target.closest("#authEntryWorkerRegisterBtn")) {
      showWorkerRegister();
    } else if (target.closest("#authSignInBack, #authCustomerRegisterBack, #authWorkerRegisterBack, #authSignInToRegister")) {
      showAuthEntry();
    } else if (target.closest("#authCustomerToSignIn, #authWorkerToSignIn, #authPasswordResetBack, #authPasswordResetToSignIn")) {
      showSignIn();
    } else if (target.closest("#authForgotPasswordBtn")) {
      showPasswordReset();
    } else if (target.closest('[data-auth-target="worker-register"], [data-registration]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const user = getCurrentUser();
      if (user?.role === "worker") {
        if (openWorkerDashboard()) openModal("authModal");
      } else if (user) {
        showAccountView();
        openModal("authModal");
      } else {
        showWorkerRegister();
        openModal("authModal");
      }
    } else if (target.closest("#authContinue")) {
      if (isAuthenticated()) {
        showAccountView();
      } else {
        showSignIn();
      }
      openModal("authModal");
    } else if (target.closest("#authAccount")) {
      showAccountView();
      openModal("authModal");
    } else if (target.closest(".auth-tab-btn")) {
      const tab = target.closest(".auth-tab-btn").dataset.authTab;
      switchAuthTab(tab);
    } else if (target.closest("[data-auth-role]")) {
      const role = target.closest("[data-auth-role]").dataset.authRole;
      if (!demoLogin(role)) {
        setAuthFeedback("That demo account is not available.", true);
        return;
      }
      updateAccountControls();
      showAccountView();
    } else if (target.closest("#authLogout, #authLogoutFromDashboard, #adminLogoutButton")) {
      signOutUser();
    } else if (target.closest("#authResendVerification")) {
      resendVerificationEmail();
    } else if (target.closest("#authRefreshVerification")) {
      refreshUserVerificationStatus();
    } else if (target.closest("#workerDashboardButton")) {
      if (openWorkerDashboard()) openModal("authModal");
    } else if (target.closest("#openWorkerDashboard")) {
      openWorkerDashboard();
    } else if (target.closest("#openAdminDashboardBtn")) {
      closeModal("authModal");
      redirectToAdminPortal();
    } else if (target.closest("#backToAccount")) {
      showAccountView();
    } else if (target.closest("#authBackToRoles")) {
      showSignedOutView(false);
    } else if (target.closest("#authEditProfileBtn")) {
      const role = getUserRole();
      if (role === "worker") {
        openProfileEditor("account");
      } else {
        openCustomerProfileEditor();
      }
    } else if (target.closest("[data-jk-action]")) {
      const actionBtn = target.closest("[data-jk-action]");
      handleJkMenuAction(actionBtn.dataset.jkAction);
    }
  });

  // Direct hash navigation listener
  window.addEventListener("hashchange", handleAuthHashNavigation);
  handleAuthHashNavigation();

  // Clear auth hash and stop active subscriptions when modal is closed
  modal.addEventListener("modal:close", () => {
    stopWorkerDashboardSubscription();
    clearAuthHash();
  });

  // Reactive UI update on profile update
  window.addEventListener("profile:updated", () => {
    updateAccountControls();
    if (activeAuthTab === "account") {
      showAccountView(true);
      setAccountFeedback("Profile updated successfully!", false);
    }
  });

  // Sync sign out when admin dashboard triggers logout
  window.addEventListener("admin:logout", () => {
    signOutUser();
  });

  // Account Deletion Flow Listeners
  const openCustomerDelBtn = document.getElementById("openCustomerAccountDeletionBtn");
  if (openCustomerDelBtn) {
    openCustomerDelBtn.addEventListener("click", () => {
      openAccountDeletionModal();
    });
  }

  const openWorkerDelBtn = document.getElementById("openWorkerAccountDeletionBtn");
  if (openWorkerDelBtn) {
    openWorkerDelBtn.addEventListener("click", () => {
      openAccountDeletionModal();
    });
  }

  const deleteAccountReasonInput = document.getElementById("deleteAccountReason");
  if (deleteAccountReasonInput) {
    deleteAccountReasonInput.addEventListener("input", () => {
      syncAccountDeletionMailtoLink();
    });
  }

  const copyDeletionRequestBtn = document.getElementById("copyDeletionRequestBtn");
  if (copyDeletionRequestBtn) {
    copyDeletionRequestBtn.addEventListener("click", async () => {
      await copyAccountDeletionRequestDetails();
    });
  }

  const mailtoDeletionRequestLink = document.getElementById("mailtoDeletionRequestLink");
  if (mailtoDeletionRequestLink) {
    mailtoDeletionRequestLink.addEventListener("click", () => {
      syncAccountDeletionMailtoLink();
      setAccountDeletionFeedback(
        `Opening your email app to send your deletion request to ${ACCOUNT_DELETION_SUPPORT_EMAIL} (typically processed within 24–48 hours). If your email app does not open, click "Copy Request Details" and send it directly to ${ACCOUNT_DELETION_SUPPORT_EMAIL}.`,
        false
      );
    });
  }

  const accountDeletionForm = document.getElementById("accountDeletionForm");
  if (accountDeletionForm) {
    accountDeletionForm.addEventListener("submit", (e) => {
      e.preventDefault();
      syncAccountDeletionMailtoLink();
      document.getElementById("mailtoDeletionRequestLink")?.click();
    });
  }

  const accountDeletionModalEl = document.getElementById("accountDeletionModal");
  if (accountDeletionModalEl) {
    accountDeletionModalEl.addEventListener("modal:close", () => {
      const reasonInput = document.getElementById("deleteAccountReason");
      if (reasonInput) reasonInput.value = "";
      setAccountDeletionFeedback("", false);
    });
  }

  // Initialize Firebase client in background without blocking UI
  (async () => {
    try {
      const { auth, isConfigured: hasConfig } = await initializeFirebaseClient();
      const methods = await getFirebaseAuthMethods();

      let lastObservedAuthUid = null;
      if (hasConfig && auth && methods && typeof methods.onAuthStateChanged === "function") {
        methods.onAuthStateChanged(
          auth,
          async (firebaseUser) => {
            try {
              if (firebaseUser) {
                if (lastObservedAuthUid && lastObservedAuthUid !== firebaseUser.uid) {
                  clearSessionScopedCaches();
                  clearRequestState();
                }
                lastObservedAuthUid = firebaseUser.uid;
                if (
                  isSigningIn ||
                  (pendingRegistrationUid && pendingRegistrationUid === firebaseUser.uid) ||
                  (pendingRegistrationEmail && pendingRegistrationEmail === firebaseUser.email?.toLowerCase().trim())
                ) {
                  return;
                }

                const profile = await resolveUserProfile(firebaseUser, { attemptSelfHeal: true });

                const currentUser = {
                  id: firebaseUser.uid,
                  firebaseUid: firebaseUser.uid,
                  role: profile.role,
                  name: profile.name,
                  email: profile.email || firebaseUser.email,
                  phone: profile.phone || null,
                  district: profile.district || null,
                  service: profile.service || null,
                  experience: profile.experience || null,
                  availability: profile.availability || "Available",
                  emailVerified: Boolean(firebaseUser.emailVerified),
                  workerId: profile.workerId || null,
                  isVerified: Boolean(profile.isVerified),
                  customerVerification: profile.customerVerification || null,
                  workerVerification: profile.workerVerification || null,
                  status: profile.status || (profile.role === "worker" ? "pending" : "active"),
                  suspensionReason: profile.suspensionReason || null,
                  authProvider: "firebase",
                  createdAt: profile.createdAt || new Date().toISOString()
                };

                saveApplicationProfile(firebaseUser.uid, {
                  ...profile,
                  emailVerified: Boolean(firebaseUser.emailVerified),
                  authProvider: "firebase"
                });

                setCurrentUser(currentUser);
                persistSessionUser(currentUser);
                setAuthStatus(AUTH_STATUS.AUTHENTICATED);
                resolveAuthReady(currentUser);
                recordSecurityEvent("AUTH_STATE_CHANGED", currentUser.role);
                updateAccountControls();
                try {
                  updateRoleBasedHome();
                } catch (_) {}

                if (typeof window !== "undefined") {
                  const currentHash = (window.location.hash || "").toLowerCase();
                  if (currentUser.role === "admin") {
                    if (currentHash === "#admin" || currentHash === "#admin-dashboard") {
                      closeModal("authModal");
                      redirectToAdminPortal();
                    }
                  } else if (currentUser.role === "worker") {
                    if (currentHash === "#worker-dashboard" || currentHash === "#dashboard") {
                      closeModal("customerRequestsModal");
                      closeModal("customerRequestDetailsModal");
                      openModal("authModal");
                      openWorkerDashboard();
                    } else if (currentHash === "#requests" || currentHash === "#my-requests") {
                      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "worker");
                      window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#worker-dashboard`);
                      closeModal("customerRequestsModal");
                      closeModal("customerRequestDetailsModal");
                      openModal("authModal");
                      openWorkerDashboard();
                    }
                  } else if (currentUser.role === "customer") {
                    if (currentHash === "#requests" || currentHash === "#my-requests") {
                      closeModal("authModal");
                      await openCustomerRequests();
                    } else if (currentHash === "#worker-dashboard" || currentHash === "#dashboard") {
                      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "customer");
                      window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}#requests`);
                      const modal = document.querySelector("#authModal .modal");
                      if (modal?.classList.contains("worker-dashboard-open")) {
                        modal.classList.remove("worker-dashboard-open");
                      }
                      closeModal("authModal");
                      await openCustomerRequests();
                    }
                  }
                }
              } else {
                clearPersistedSession();
                const current = getCurrentUser();
                if (current?.authProvider === "firebase") {
                  clearCurrentUser();
                  recordSecurityEvent("AUTH_STATE_CHANGED", null);
                  updateAccountControls();
                  try {
                    updateRoleBasedHome();
                  } catch (_) {}
                  // Guard: do NOT reset panel or close modal if user is actively filling out a registration, login, or password reset form
                  const isInteractingWithForm = ["signin", "customer-register", "worker-register", "password-reset"].includes(activeAuthTab);
                  if (!isInteractingWithForm) {
                    showSignedOutView(false);
                  }
                }
                resolveAuthReady(null);
              }
            } catch (observerErr) {
              console.warn("[JKFixHub Auth] Auth observer handler notice:", observerErr?.message || observerErr);
              resolveAuthReady(getCurrentUser());
            }
          },
          (authError) => {
            console.warn("[JKFixHub Auth] onAuthStateChanged background notice:", authError?.message || authError);
            resolveAuthReady(getCurrentUser());
          }
        );
      } else {
        resolveAuthReady(getCurrentUser());
      }
    } catch (e) {
      console.warn("[JKFixHub Auth] Background Firebase observer setup notice:", e?.message || e);
      resolveAuthReady(getCurrentUser());
    }
  })();
}
