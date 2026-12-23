import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Check,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Phone,
  Shield,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import toast from "react-hot-toast";
import { supabase } from "../lib/supabase";
import { cn } from "../lib/utils";
import { getBrandConfig } from "../lib/branding";
import { AgentPolicyButton } from "./AgentPolicies";
import Rvtech from "../assets/RVCTECH.png";

type ResetStep = "phone" | "otp" | "password" | "done";
type ResetRole = "pu_agent" | "ward_admin" | "lga_admin";

const COMMON_WEAK_PASSWORDS = new Set([
  "123456",
  "1234567",
  "12345678",
  "123456789",
  "password",
  "qwerty",
  "111111",
  "000000",
  "222222",
  "333333",
  "444444",
  "555555",
  "666666",
  "777777",
  "888888",
  "999999",
  "123123",
  "admin123",
  "abcdef",
  "pass123",
  "secret",
]);

function normalizePhoneDisplay(raw: string): string {
  let clean = raw.replace(/\D/g, "");
  if (clean.startsWith("234") && clean.length >= 13) clean = "0" + clean.slice(3);
  return clean.slice(0, 11);
}

function isValidNigerianPhone(raw: string): boolean {
  return /^0[789]\d{9}$/.test(normalizePhoneDisplay(raw));
}

function validatePasswordStrength(pwd: string): string | null {
  if (!pwd || pwd.trim().length === 0) return "Password is required";
  if (pwd.length < 6 || pwd.length > 24) return "Password must be between 6 and 24 characters";
  if (COMMON_WEAK_PASSWORDS.has(pwd.toLowerCase())) {
    return "This password is too common and weak. Please choose a stronger password.";
  }
  if (/^(.)\1+$/.test(pwd)) return "Password cannot be all the same character";
  if (!/[a-zA-Z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return "Password must include both letters and numbers (e.g. Agent2027)";
  }
  return null;
}

function getPasswordStrength(pwd: string) {
  if (!pwd) return { score: 0, label: "", color: "bg-gray-200", text: "text-gray-400" };
  if (validatePasswordStrength(pwd)) {
    return { score: 1, label: "Weak", color: "bg-red-500", text: "text-red-600" };
  }
  const hasSymbolsOrUpper = /[^a-zA-Z0-9]|[A-Z]/.test(pwd);
  if (pwd.length >= 8 && hasSymbolsOrUpper) {
    return { score: 3, label: "Strong", color: "bg-green-500", text: "text-green-600" };
  }
  return { score: 2, label: "Good", color: "bg-amber-500", text: "text-amber-600" };
}

async function callForgotPasswordEndpoint(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("agent-forgot-password", { body });
  if (error) {
    const details =
      error.context instanceof Response ? await error.context.json().catch(() => null) : null;
    throw new Error(details?.error || details?.message || "Request failed. Please try again.");
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export default function ForgotPassword() {
  const brand = getBrandConfig();
  const navigate = useNavigate();

  const [step, setStep] = useState<ResetStep>("phone");
  const [role, setRole] = useState<ResetRole>("pu_agent");
  const [phone, setPhone] = useState("");
  const [confirmationCode, setConfirmationCode] = useState("");
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizePhoneDisplay(phone);
    if (!isValidNigerianPhone(normalized)) {
      setErrorMsg("Please enter a valid 11-digit Nigerian phone number (e.g. 08031234567).");
      return;
    }
    setIsLoading(true);
    setErrorMsg("");
    try {
      const res = await callForgotPasswordEndpoint({
        action: "request_otp",
        role,
        phone: normalized,
        confirmationCode: role === "pu_agent" ? confirmationCode.trim() : "",
      });
      toast.success(
        res?.message || "If eligible, a 6-character OTP has been sent to your phone via SMS.",
      );
      setStep("otp");
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to send OTP right now.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = otp.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(cleanOtp)) {
      setErrorMsg("Enter the 6-character alphanumeric OTP sent to your phone.");
      return;
    }
    setIsLoading(true);
    setErrorMsg("");
    try {
      await callForgotPasswordEndpoint({
        action: "verify_otp",
        phone: normalizePhoneDisplay(phone),
        otp: cleanOtp,
      });
      setStep("password");
    } catch (err: any) {
      setErrorMsg(err?.message || "Invalid or expired OTP code.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) {
      setErrorMsg(pwdErr);
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }

    setIsLoading(true);
    setErrorMsg("");
    try {
      await callForgotPasswordEndpoint({
        action: "reset_password",
        phone: normalizePhoneDisplay(phone),
        otp: otp.trim().toUpperCase(),
        newPassword,
        confirmationCode: role === "pu_agent" ? confirmationCode.trim() : "",
      });
      setOtp("");
      setConfirmationCode("");
      setNewPassword("");
      setConfirmPassword("");
      window.history.replaceState(null, "", "/forgot-password");
      toast.success("Password updated successfully!");
      setStep("done");
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to change password. Please check your details.");
    } finally {
      setIsLoading(false);
    }
  };

  const strength = getPasswordStrength(newPassword);

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col justify-between py-6 sm:py-10 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="absolute top-0 left-0 w-full h-80 sm:h-96 bg-[#004d25] rounded-b-[40%] scale-x-150 transform -translate-y-16 z-0 shadow-lg" />

      <main className="flex-1 flex flex-col justify-center my-auto relative z-10 pt-2 pb-4">
        <header className="sm:mx-auto sm:w-full sm:max-w-md text-center px-4">
          <div className="flex justify-center items-center">
            {brand.logoUrl ? (
              <img
                src={brand.logoUrl}
                alt={brand.appName}
                className="h-14 sm:h-16 w-auto object-contain"
                style={{ filter: "brightness(0) invert(1)", maxWidth: "160px" }}
              />
            ) : (
              <div className="w-16 h-16 bg-[#d4af37] rounded-2xl flex items-center justify-center shadow-xl transform rotate-12">
                <Shield className="text-[#004d25] w-9 h-9 -rotate-12" />
              </div>
            )}
          </div>
          <h1 className="mt-4 text-center text-2xl sm:text-3xl font-extrabold text-white tracking-tight drop-shadow-sm">
            Reset Password
          </h1>
          <p className="mt-1 text-center text-xs sm:text-sm text-green-100/90 font-medium">
            {brand.appName} • Secure Agent Password Recovery
          </p>
        </header>

        <section className="mt-6 mx-4 sm:mx-auto sm:w-full sm:max-w-md">
          <div className="bg-white py-8 px-6 sm:px-8 shadow-xl rounded-2xl border border-gray-100">
            {step === "phone" && (
              <form className="space-y-4" onSubmit={handleRequestOtp}>
                <div>
                  <label htmlFor="reset-role" className="block text-sm font-medium text-gray-700">
                    Your Role
                  </label>
                  <div className="mt-1 relative rounded-md shadow-sm">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <UserCheck className="h-5 w-5 text-gray-400" />
                    </div>
                    <select
                      id="reset-role"
                      value={role}
                      onChange={(e) => {
                        setRole(e.target.value as ResetRole);
                        setErrorMsg("");
                      }}
                      className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 pr-3 sm:text-sm border-gray-300 rounded-md py-3 border bg-white"
                    >
                      <option value="pu_agent">Polling Unit Agent (PU Agent)</option>
                      <option value="ward_admin">Ward Admin</option>
                      <option value="lga_admin">LGA Coordinator</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="reset-phone" className="block text-sm font-medium text-gray-700">
                    Registered Phone Number
                  </label>
                  <div className="mt-1 relative rounded-md shadow-sm">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Phone className="h-5 w-5 text-gray-400" />
                    </div>
                    <input
                      id="reset-phone"
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => {
                        setPhone(normalizePhoneDisplay(e.target.value));
                        setErrorMsg("");
                      }}
                      className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 sm:text-sm border-gray-300 rounded-md py-3 border"
                      placeholder="08031234567"
                    />
                  </div>
                </div>

                {role === "pu_agent" && (
                  <div>
                    <label
                      htmlFor="confirmation-code"
                      className="block text-sm font-medium text-gray-700"
                    >
                      Admin Confirmation Code
                    </label>
                    <div className="mt-1 relative rounded-md shadow-sm">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                        <ShieldCheck className="h-5 w-5 text-gray-400" />
                      </div>
                      <input
                        id="confirmation-code"
                        type="text"
                        value={confirmationCode}
                        onChange={(e) => {
                          setConfirmationCode(e.target.value);
                          setErrorMsg("");
                        }}
                        className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 pr-3 sm:text-sm border-gray-300 rounded-md py-3 border font-mono"
                        placeholder="Code from Ward, LGA, or State Admin"
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-gray-500">
                      Enter the confirmation code provided by your Ward, LGA, or State Admin before
                      requesting an OTP.
                    </p>
                  </div>
                )}

                {errorMsg && (
                  <div className="flex items-center gap-2 text-xs text-red-600 font-medium bg-red-50 p-2.5 rounded-lg border border-red-200">
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full flex justify-center items-center py-3 px-4 rounded-xl shadow-sm text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] disabled:opacity-50 cursor-pointer transition-all"
                >
                  {isLoading ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      Verify &amp; Send OTP <ChevronRight className="ml-2 h-4 w-4" />
                    </>
                  )}
                </button>
              </form>
            )}

            {step === "otp" && (
              <form className="space-y-5" onSubmit={handleVerifyOtp}>
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900">
                  Enter the 6-character alphanumeric OTP sent to{" "}
                  <strong className="font-mono">{normalizePhoneDisplay(phone)}</strong>.
                </div>

                <div>
                  <label htmlFor="reset-otp" className="block text-sm font-medium text-gray-700">
                    6-Character OTP Code
                  </label>
                  <div className="mt-1 relative rounded-md shadow-sm">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <KeyRound className="h-5 w-5 text-gray-400" />
                    </div>
                    <input
                      id="reset-otp"
                      type="text"
                      required
                      maxLength={6}
                      value={otp}
                      onChange={(e) => {
                        setOtp(
                          e.target.value
                            .toUpperCase()
                            .replace(/[^A-Z0-9]/g, "")
                            .slice(0, 6),
                        );
                        setErrorMsg("");
                      }}
                      className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 pr-4 font-mono tracking-[0.25em] uppercase text-base border-gray-300 rounded-md py-3 border"
                      placeholder="A7K9M2"
                    />
                  </div>
                </div>

                {errorMsg && (
                  <div className="flex items-center gap-2 text-xs text-red-600 font-medium bg-red-50 p-2.5 rounded-lg border border-red-200">
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setStep("phone");
                      setErrorMsg("");
                    }}
                    className="px-4 py-3 border border-gray-300 rounded-xl text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer flex items-center gap-1"
                  >
                    <ChevronLeft size={16} /> Back
                  </button>
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="flex-1 flex justify-center items-center py-3 px-4 rounded-xl shadow-sm text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] disabled:opacity-50 cursor-pointer"
                  >
                    {isLoading ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <>
                        Verify OTP <ChevronRight className="ml-2 h-4 w-4" />
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

            {step === "password" && (
              <form className="space-y-4" onSubmit={handleResetPassword}>
                <div>
                  <label htmlFor="new-password" className="block text-sm font-medium text-gray-700">
                    New Password
                  </label>
                  <div className="mt-1 relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-gray-400" />
                    </div>
                    <input
                      id="new-password"
                      type={showPassword ? "text" : "password"}
                      required
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        setErrorMsg("");
                      }}
                      className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 pr-10 sm:text-sm border-gray-300 rounded-md py-2.5 border"
                      placeholder="Min. 6 chars with letters & numbers"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 cursor-pointer"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="confirm-new-password"
                    className="block text-sm font-medium text-gray-700"
                  >
                    Confirm New Password
                  </label>
                  <div className="mt-1 relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-gray-400" />
                    </div>
                    <input
                      id="confirm-new-password"
                      type={showConfirmPassword ? "text" : "password"}
                      required
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        setErrorMsg("");
                      }}
                      className="focus:ring-[#004d25] focus:border-[#004d25] block w-full pl-10 pr-10 sm:text-sm border-gray-300 rounded-md py-2.5 border"
                      placeholder="Re-enter new password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 cursor-pointer"
                    >
                      {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {newPassword && (
                  <div className="space-y-1.5 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-500 font-medium">Password Strength:</span>
                      <span className={cn("font-bold", strength.text)}>{strength.label}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 h-1.5">
                      {[1, 2, 3].map((lvl) => (
                        <div
                          key={lvl}
                          className={cn(
                            "rounded-full h-full transition-colors",
                            strength.score >= lvl ? strength.color : "bg-gray-200",
                          )}
                        />
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px]">
                      <span
                        className={cn(
                          "flex items-center gap-1 font-medium",
                          newPassword.length >= 6 ? "text-green-600" : "text-gray-400",
                        )}
                      >
                        <Check size={12} /> Min 6 chars
                      </span>
                      <span
                        className={cn(
                          "flex items-center gap-1 font-medium",
                          /[a-zA-Z]/.test(newPassword) && /[0-9]/.test(newPassword)
                            ? "text-green-600"
                            : "text-gray-400",
                        )}
                      >
                        <Check size={12} /> Letters & numbers
                      </span>
                    </div>
                  </div>
                )}

                {errorMsg && (
                  <div className="flex items-center gap-2 text-xs text-red-600 font-medium bg-red-50 p-2.5 rounded-lg border border-red-200">
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full flex justify-center items-center py-3 px-4 rounded-xl shadow-sm text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] disabled:opacity-50 cursor-pointer"
                >
                  {isLoading ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      Update Password <Check className="ml-2 h-4 w-4" />
                    </>
                  )}
                </button>
              </form>
            )}

            {step === "done" && (
              <div className="text-center space-y-4 py-2">
                <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 text-[#004d25] flex items-center justify-center">
                  <CheckCircle className="w-8 h-8" />
                </div>
                <h2 className="text-lg font-bold text-gray-900">Password Updated</h2>
                <p className="text-sm text-gray-600">
                  Your password has been changed successfully. Sign in using your phone number and
                  new password.
                </p>
                <button
                  type="button"
                  onClick={() => navigate("/", { replace: true })}
                  className="w-full flex justify-center items-center py-3 px-4 rounded-xl text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] cursor-pointer"
                >
                  Go to Sign In <ChevronRight className="ml-2 h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="relative z-10 flex w-full flex-col items-center pb-3 pt-2">
        <nav
          aria-label="Policies"
          className="flex flex-wrap justify-center gap-x-4 px-3 text-xs font-medium text-[#004d25]"
        >
          <AgentPolicyButton policy="terms" />
          <AgentPolicyButton policy="privacy" />
        </nav>
        <div className="flex flex-row items-center justify-center gap-0 px-1 -mb-6 sm:-mb-8">
          <p className="italic text-xs sm:text-sm text-yellow-600 whitespace-nowrap">
            Designed &amp; Powered By
          </p>
          <img
            src={Rvtech}
            alt="RVTech"
            className="-ml-6 h-32 sm:h-36 object-contain filter brightness-[.15] sepia-[0.3] saturate-[3.5] hue-rotate-[25deg] contrast-[.1] drop-shadow-[0_0_8px_rgba(212,175,55,0.35)]"
          />
        </div>
      </footer>
    </div>
  );
}
