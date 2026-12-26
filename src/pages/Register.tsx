import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Landmark,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from "lucide-react";
import toast from "react-hot-toast";
import { supabase } from "../lib/supabase";
import { cn } from "../lib/utils";
import { getBrandConfig } from "../lib/branding";
import { AgentPolicyButton } from "./AgentPolicies";
import Rvtech from "../assets/RVCTECH.png";

type Step = "personal" | "bank" | "jurisdiction" | "whatsapp";

interface BankOption {
  id: number;
  name: string;
  code: string;
  active: boolean;
}

interface JurisdictionOption {
  id: number;
  name: string;
  ward_number?: string | number | null;
  no?: string | number | null;
  puId?: string | null;
}

interface RegistrationSuccess {
  name: string;
  phone: string;
  state: string;
  lga: string;
  ward: string;
  pollingUnit: string;
}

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

function generateStrongPassword(length = 8): string {
  const targetLength = Math.max(6, Math.min(24, length));
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const all = letters + digits;
  const buf = new Uint8Array(targetLength);
  crypto.getRandomValues(buf);
  let pwd = "ADC";
  pwd += digits[buf[0] % digits.length];
  pwd += letters[buf[1] % letters.length];
  for (let i = pwd.length; i < targetLength; i++) {
    pwd += all[buf[i] % all.length];
  }
  return pwd;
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
  if (!pwd) {
    return { score: 0, label: "", color: "bg-gray-200", text: "text-gray-400" };
  }
  if (validatePasswordStrength(pwd)) {
    return { score: 1, label: "Weak", color: "bg-red-500", text: "text-red-600" };
  }
  const hasSymbolsOrUpper = /[^a-zA-Z0-9]|[A-Z]/.test(pwd);
  if (pwd.length >= 8 && hasSymbolsOrUpper) {
    return { score: 3, label: "Strong", color: "bg-green-500", text: "text-green-600" };
  }
  return { score: 2, label: "Good", color: "bg-amber-500", text: "text-amber-600" };
}

function normalizePhoneDisplay(raw: string): string {
  let clean = raw.replace(/\D/g, "");
  if (clean.startsWith("234") && clean.length >= 13) clean = "0" + clean.slice(3);
  return clean.slice(0, 11);
}

function isValidNigerianPhone(raw: string): boolean {
  const clean = normalizePhoneDisplay(raw);
  return /^0[789]\d{9}$/.test(clean);
}

async function callRegisterEndpoint(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("agent-register", { body });
  if (error) {
    const details =
      error.context instanceof Response ? await error.context.json().catch(() => null) : null;
    throw new Error(details?.error || details?.message || "Request failed. Please try again.");
  }
  if (data?.error) {
    throw new Error(data.error);
  }
  return data;
}

export default function Register() {
  const brand = getBrandConfig();
  const navigate = useNavigate();

  const [step, setStep] = useState<Step>("personal");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState<RegistrationSuccess | null>(null);

  // Personal state
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [picture, setPicture] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [personalError, setPersonalError] = useState("");
  const [isCheckingPhone, setIsCheckingPhone] = useState(false);
  const [phoneCheck, setPhoneCheck] = useState<{
    checkedPhone: string;
    available: boolean;
    prefilled?: boolean;
    message?: string;
  } | null>(null);
  const [isPrefilledCompletion, setIsPrefilledCompletion] = useState(false);
  const [prefilledLocks, setPrefilledLocks] = useState({
    state: false,
    lga: false,
    ward: false,
    pu: false,
  });

  // Camera state
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Bank state
  const [banksList, setBanksList] = useState<BankOption[]>([]);
  const [selectedBankCode, setSelectedBankCode] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  const [isFetchingBanks, setIsFetchingBanks] = useState(false);
  const [isVerifyingAccount, setIsVerifyingAccount] = useState(false);
  const [bankVerificationError, setBankVerificationError] = useState("");
  const [isAccountVerified, setIsAccountVerified] = useState(false);

  // Jurisdiction state
  const [states, setStates] = useState<JurisdictionOption[]>([]);
  const [lgas, setLgas] = useState<JurisdictionOption[]>([]);
  const [wards, setWards] = useState<JurisdictionOption[]>([]);
  const [pus, setPus] = useState<JurisdictionOption[]>([]);
  const [selectedState, setSelectedState] = useState("");
  const [selectedLga, setSelectedLga] = useState("");
  const [selectedWard, setSelectedWard] = useState("");
  const [selectedPu, setSelectedPu] = useState("");
  const [confirmationCode, setConfirmationCode] = useState("");
  const [loadingGeo, setLoadingGeo] = useState(false);
  const [jurisdictionError, setJurisdictionError] = useState("");

  const sortWards = (list: JurisdictionOption[]) =>
    [...list].sort((a, b) => {
      const numA = parseInt(String(a.ward_number || ""), 10);
      const numB = parseInt(String(b.ward_number || ""), 10);
      if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
      return (a.name || "").localeCompare(b.name || "");
    });

  const sortPus = (list: JurisdictionOption[]) =>
    [...list].sort((a, b) => {
      const noA = parseInt(String(a.no || (a.puId ? a.puId.split("-").pop() : "") || ""), 10);
      const noB = parseInt(String(b.no || (b.puId ? b.puId.split("-").pop() : "") || ""), 10);
      if (!isNaN(noA) && !isNaN(noB)) return noA - noB;
      return (a.name || "").localeCompare(b.name || "");
    });

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsCameraActive(false);
    setCameraError("");
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  // Load selectable states (Lagos and Ogun by default)
  useEffect(() => {
    supabase
      .from("states")
      .select("id,name")
      .order("name")
      .then(({ data }) => {
        if (data) {
          const allowed = new Set(["LAGOS", "OGUN"]);
          setStates(data.filter((s) => allowed.has((s.name || "").trim().toUpperCase())));
        }
      });
  }, []);

  // Load banks via secure backend proxy when visiting Bank step
  useEffect(() => {
    if (step === "bank" && banksList.length === 0 && !isFetchingBanks) {
      setIsFetchingBanks(true);
      callRegisterEndpoint({ action: "banks" })
        .then((res) => {
          if (res?.status && Array.isArray(res.data)) {
            setBanksList(res.data);
          }
        })
        .catch(() => {
          setBankVerificationError(
            "Could not load banks list right now. You can skip this step and add bank details later.",
          );
        })
        .finally(() => setIsFetchingBanks(false));
    }
  }, [step, banksList.length, isFetchingBanks]);

  const startCamera = async () => {
    setCameraError("");
    setIsCameraActive(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      setCameraError("Camera access denied or unavailable. You can upload an image file instead.");
    }
  };

  const capturePhoto = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement("canvas");
    const width = video.videoWidth || 640;
    const height = video.videoHeight || 640;
    const size = Math.min(width, height);
    canvas.width = 400;
    canvas.height = 400;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(video, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 400, 400);
      setPicture(canvas.toDataURL("image/jpeg", 0.85));
    }
    stopCamera();
  };

  const handleImageUpload = (file: File) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      toast.error("Please select a JPEG, PNG, or WebP image.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxSide = 480;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          setPicture(canvas.toDataURL("image/jpeg", 0.82));
        }
      };
      img.onerror = () => toast.error("Could not read image file.");
      img.src = typeof reader.result === "string" ? reader.result : "";
    };
    reader.readAsDataURL(file);
  };

  const loadPrefilledJurisdiction = async (
    stateId?: number | null,
    lgaId?: number | null,
    wardId?: number | null,
    puId?: number | null,
  ) => {
    if (!stateId) return;
    setLoadingGeo(true);
    try {
      const sVal = String(stateId);
      setSelectedState(sVal);
      const { data: lgaRows } = await supabase
        .from("local_governments")
        .select("id,name")
        .eq("state_id", stateId)
        .order("name");
      setLgas(lgaRows || []);

      if (lgaId) {
        const lVal = String(lgaId);
        setSelectedLga(lVal);
        const { data: wardRows } = await supabase
          .from("wards")
          .select("id,name,ward_number")
          .eq("localgovernment_id", lgaId);
        setWards(sortWards(wardRows || []));

        if (wardId) {
          const wVal = String(wardId);
          setSelectedWard(wVal);
          const { data: puRows } = await supabase
            .from("polling_units")
            .select("id,name,no,puId")
            .eq("ward_id", wardId);
          setPus(sortPus(puRows || []));
          setSelectedPu(puId ? String(puId) : "");
        } else {
          setSelectedWard("");
          setSelectedPu("");
          setPus([]);
        }
      } else {
        setSelectedLga("");
        setSelectedWard("");
        setSelectedPu("");
        setWards([]);
        setPus([]);
      }
    } finally {
      setLoadingGeo(false);
    }
  };

  const handleStateChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setSelectedState(val);
    setSelectedLga("");
    setSelectedWard("");
    setSelectedPu("");
    setLgas([]);
    setWards([]);
    setPus([]);
    setJurisdictionError("");
    if (val) {
      setLoadingGeo(true);
      const { data } = await supabase
        .from("local_governments")
        .select("id,name")
        .eq("state_id", val)
        .order("name");
      setLgas(data || []);
      setLoadingGeo(false);
    }
  };

  const handleLgaChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setSelectedLga(val);
    setSelectedWard("");
    setSelectedPu("");
    setWards([]);
    setPus([]);
    setJurisdictionError("");
    if (val) {
      setLoadingGeo(true);
      const { data } = await supabase
        .from("wards")
        .select("id,name,ward_number")
        .eq("localgovernment_id", val);
      setWards(sortWards(data || []));
      setLoadingGeo(false);
    }
  };

  const handleWardChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setSelectedWard(val);
    setSelectedPu("");
    setPus([]);
    setJurisdictionError("");
    if (val) {
      setLoadingGeo(true);
      const { data } = await supabase
        .from("polling_units")
        .select("id,name,no,puId")
        .eq("ward_id", val);
      setPus(sortPus(data || []));
      setLoadingGeo(false);
    }
  };

  const validatePersonalStep = (): boolean => {
    if (!firstName.trim()) {
      setPersonalError("Please enter your first name.");
      return false;
    }
    if (!lastName.trim()) {
      setPersonalError("Please enter your last name.");
      return false;
    }
    if (!isValidNigerianPhone(phone)) {
      setPersonalError("Please enter a valid 11-digit Nigerian phone number (e.g. 08031234567).");
      return false;
    }
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) {
      setPersonalError(pwdErr);
      return false;
    }
    if (!confirmPassword) {
      setPersonalError("Please confirm your password.");
      return false;
    }
    if (password !== confirmPassword) {
      setPersonalError("Passwords do not match.");
      return false;
    }
    setPersonalError("");
    return true;
  };

  const verifyPhoneAvailability = async (): Promise<boolean> => {
    const normalized = normalizePhoneDisplay(phone);
    if (!isValidNigerianPhone(normalized)) {
      const msg = "Please enter a valid 11-digit Nigerian phone number (e.g. 08031234567).";
      setPhoneCheck({ checkedPhone: normalized, available: false, message: msg });
      setPersonalError(msg);
      return false;
    }

    if (phoneCheck && phoneCheck.checkedPhone === normalized) {
      if (!phoneCheck.available) {
        setPersonalError(
          phoneCheck.message ||
            "This phone number is already registered. Please sign in or use a different number.",
        );
        return false;
      }
      return true;
    }

    setIsCheckingPhone(true);
    try {
      const res = await callRegisterEndpoint({
        action: "check_phone",
        phone: normalized,
      });
      if (res?.valid && res?.exists && res?.completed === false && res?.prefill) {
        setIsPrefilledCompletion(true);
        setPrefilledLocks({
          state: Boolean(res.prefill.stateId),
          lga: Boolean(res.prefill.lgaId),
          ward: Boolean(res.prefill.wardId),
          pu: false,
        });
        if (res.prefill.firstName) setFirstName(res.prefill.firstName);
        if (res.prefill.lastName) setLastName(res.prefill.lastName);
        if (res.prefill.bankName) setBankName(res.prefill.bankName);
        if (res.prefill.accountName) setAccountName(res.prefill.accountName);
        if (res.prefill.accountNumber) setAccountNumber(res.prefill.accountNumber);
        void loadPrefilledJurisdiction(
          res.prefill.stateId,
          res.prefill.lgaId,
          res.prefill.wardId,
          res.prefill.puId,
        );
        setConfirmationCode("");
        setPersonalError("");
        setPhoneCheck({
          checkedPhone: normalized,
          available: true,
          prefilled: true,
          message:
            "Record found! Your details have been pre-filled. Set a password and review your details to complete registration.",
        });
        toast.success("Pre-filled record loaded!");
        return true;
      }
      if (!res?.valid || res?.exists) {
        setIsPrefilledCompletion(false);
        setPrefilledLocks({ state: false, lga: false, ward: false, pu: false });
        const msg =
          res?.message ||
          "This phone number is already registered. Please sign in or use a different number.";
        setPhoneCheck({ checkedPhone: normalized, available: false, message: msg });
        setPersonalError(msg);
        return false;
      }
      setIsPrefilledCompletion(false);
      setPrefilledLocks({ state: false, lga: false, ward: false, pu: false });
      setPhoneCheck({ checkedPhone: normalized, available: true });
      return true;
    } catch (err: any) {
      setPersonalError(err?.message || "Could not verify phone number. Please try again.");
      return false;
    } finally {
      setIsCheckingPhone(false);
    }
  };

  const handleProceedFromPersonal = async (nextStep: Step) => {
    if (!validatePersonalStep()) return;
    const phoneOk = await verifyPhoneAvailability();
    if (!phoneOk) return;
    setStep(nextStep);
  };

  const handleVerifyBank = async () => {
    if (!selectedBankCode) {
      setBankVerificationError("Please select a bank first.");
      return;
    }
    const cleanNum = accountNumber.trim();
    if (!/^\d{10}$/.test(cleanNum)) {
      setBankVerificationError("Account number must be exactly 10 digits.");
      return;
    }
    setIsVerifyingAccount(true);
    setBankVerificationError("");
    try {
      const res = await callRegisterEndpoint({
        action: "verify_bank",
        accountNumber: cleanNum,
        bankCode: selectedBankCode,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: normalizePhoneDisplay(phone),
      });
      if (!res?.status || !res?.data?.account_name) {
        setBankVerificationError(res?.message || "Could not verify this account number.");
        setIsAccountVerified(false);
        return;
      }
      setAccountName(String(res.data.account_name));
      setIsAccountVerified(true);
      toast.success(`Account verified: ${res.data.account_name}`);
    } catch (err: any) {
      setBankVerificationError(err?.message || "Could not verify bank account right now.");
      setIsAccountVerified(false);
    } finally {
      setIsVerifyingAccount(false);
    }
  };

  const clearUnverifiedBank = () => {
    setSelectedBankCode("");
    setBankName("");
    setAccountNumber("");
    setAccountName("");
    setIsAccountVerified(false);
    setBankVerificationError("");
  };

  const handleNextFromBank = () => {
    if (accountNumber.trim().length > 0 && !isAccountVerified) {
      clearUnverifiedBank();
      toast("Unverified bank details skipped. You can add them later in Payment.", { icon: "ℹ️" });
    }
    setStep("jurisdiction");
  };

  const validateJurisdictionStep = (): boolean => {
    if (!selectedState || !selectedLga || !selectedWard || !selectedPu) {
      setJurisdictionError("Please select your State, LGA, Ward, and Polling Unit.");
      return false;
    }
    if (selectedState === "24" && !isPrefilledCompletion && !confirmationCode.trim()) {
      setJurisdictionError(
        "Admin confirmation code is required for Lagos registration. Obtain one from your Ward, LGA, or State Admin.",
      );
      return false;
    }
    setJurisdictionError("");
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validatePersonalStep()) {
      setStep("personal");
      return;
    }
    if (!validateJurisdictionStep()) {
      setStep("jurisdiction");
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        action: "register",
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: normalizePhoneDisplay(phone),
        password,
        stateId: Number.parseInt(selectedState, 10),
        lgaId: Number.parseInt(selectedLga, 10),
        wardId: Number.parseInt(selectedWard, 10),
        puId: Number.parseInt(selectedPu, 10),
        confirmationCode: confirmationCode.trim(),
      };
      if (picture) payload.picture = picture;
      if (isAccountVerified && bankName && accountNumber && accountName) {
        payload.bankName = bankName;
        payload.accountNumber = accountNumber;
        payload.accountName = accountName;
      }

      const res = await callRegisterEndpoint(payload);
      stopCamera();
      setPassword("");
      setConfirmPassword("");
      setConfirmationCode("");
      setPicture("");
      window.history.replaceState(null, "", "/register");
      setSuccess({
        name: res?.agent?.name || `${firstName.trim()} ${lastName.trim()}`,
        phone: res?.agent?.phone || normalizePhoneDisplay(phone),
        state:
          res?.jurisdiction?.state ||
          states.find((s) => String(s.id) === selectedState)?.name ||
          "",
        lga: res?.jurisdiction?.lga || lgas.find((l) => String(l.id) === selectedLga)?.name || "",
        ward:
          res?.jurisdiction?.ward || wards.find((w) => String(w.id) === selectedWard)?.name || "",
        pollingUnit:
          res?.jurisdiction?.pollingUnit ||
          pus.find((p) => String(p.id) === selectedPu)?.name ||
          "",
      });
      toast.success("PU Agent registration completed!");
    } catch (err: any) {
      toast.error(err?.message || "Could not complete registration. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const strength = getPasswordStrength(password);
  const selectedStateName = states.find((s) => String(s.id) === selectedState)?.name || "—";
  const selectedLgaName = lgas.find((l) => String(l.id) === selectedLga)?.name || "—";
  const selectedWardName = wards.find((w) => String(w.id) === selectedWard)?.name || "—";
  const selectedPuName = pus.find((p) => String(p.id) === selectedPu)?.name || "—";

  const tabs: { key: Step; label: string }[] = [
    { key: "personal", label: "Personal" },
    { key: "bank", label: "Bank" },
    { key: "jurisdiction", label: "Jurisdiction" },
    { key: "whatsapp", label: "Finish" },
  ];

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col justify-between py-6 sm:py-10 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="absolute top-0 left-0 w-full h-80 sm:h-96 bg-[#004d25] rounded-b-[40%] scale-x-150 transform -translate-y-16 z-0 shadow-lg" />

      <main className="flex-1 flex flex-col justify-center my-auto relative z-10 pt-2 pb-4">
        <header className="sm:mx-auto sm:w-full sm:max-w-lg text-center px-4">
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
            PU Agent Registration
          </h1>
          <p className="mt-1 text-center text-xs sm:text-sm text-green-100/90 font-medium">
            {brand.appName} • Polling Unit Agent Self-Registration
          </p>
        </header>

        <section className="mt-6 mx-4 sm:mx-auto sm:w-full sm:max-w-lg">
          <div className="bg-white shadow-xl rounded-2xl border border-gray-100 overflow-hidden">
            {success ? (
              <div className="p-6 sm:p-8 text-center space-y-5">
                <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 text-[#004d25] flex items-center justify-center">
                  <CheckCircle className="w-9 h-9" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-gray-900">Registration Complete!</h2>
                  <p className="text-sm text-gray-600 mt-1">
                    Your Polling Unit Agent account has been created. Sign in using your phone
                    number and password to access your dashboard and connect WhatsApp.
                  </p>
                </div>
                <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-left text-sm space-y-2">
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-500">Full Name</span>
                    <span className="font-semibold text-gray-900">{success.name}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-500">Phone Number</span>
                    <span className="font-mono font-semibold text-gray-900">{success.phone}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-500">Role</span>
                    <span className="text-xs font-bold bg-emerald-100 text-[#004d25] px-2 py-0.5 rounded-full">
                      Polling Unit Agent
                    </span>
                  </div>
                  <div className="border-t border-gray-200 pt-2 space-y-1 text-xs text-gray-600">
                    <p>
                      <strong className="text-gray-800">State:</strong> {success.state}
                    </p>
                    <p>
                      <strong className="text-gray-800">LGA:</strong> {success.lga}
                    </p>
                    <p>
                      <strong className="text-gray-800">Ward:</strong> {success.ward}
                    </p>
                    <p>
                      <strong className="text-gray-800">Polling Unit:</strong> {success.pollingUnit}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => navigate("/", { replace: true })}
                  className="w-full flex justify-center items-center py-3 px-4 rounded-xl text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] transition-all cursor-pointer shadow-sm"
                >
                  Go to Sign In <ChevronRight className="ml-2 h-4 w-4" />
                </button>
              </div>
            ) : (
              <>
                {/* Step tabs */}
                <div className="flex border-b border-gray-200 bg-gray-50/70">
                  {tabs.map((t, index) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => {
                        if (t.key === "personal") {
                          setStep("personal");
                        } else if (t.key === "bank") {
                          void handleProceedFromPersonal("bank");
                        } else if (t.key === "jurisdiction") {
                          if (step === "personal") {
                            void handleProceedFromPersonal("jurisdiction");
                          } else if (validatePersonalStep()) {
                            handleNextFromBank();
                          }
                        } else if (t.key === "whatsapp") {
                          if (step === "personal") {
                            if (validateJurisdictionStep()) {
                              void handleProceedFromPersonal("whatsapp");
                            }
                          } else if (validatePersonalStep() && validateJurisdictionStep()) {
                            setStep("whatsapp");
                          }
                        }
                      }}
                      className={cn(
                        "flex-1 py-3 px-1 text-xs font-semibold text-center border-b-2 transition-colors cursor-pointer",
                        step === t.key
                          ? "border-[#004d25] text-[#004d25] bg-white"
                          : "border-transparent text-gray-500 hover:text-gray-700",
                      )}
                    >
                      {index + 1}. {t.label}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleSubmit} className="p-6 space-y-4">
                  {step === "personal" && (
                    <div className="space-y-4">
                      {/* Photo capture / upload */}
                      {isCameraActive ? (
                        <div className="bg-black/95 rounded-xl p-4 text-white flex flex-col items-center space-y-3">
                          <div className="relative w-48 h-48 rounded-xl overflow-hidden border-2 border-[#d4af37] bg-black flex items-center justify-center">
                            <video
                              ref={videoRef}
                              autoPlay
                              playsInline
                              muted
                              className="w-full h-full object-cover"
                            />
                            <div className="absolute inset-4 rounded-full border-2 border-dashed border-white/60 pointer-events-none" />
                          </div>
                          {cameraError ? (
                            <p className="text-center text-xs text-red-300">{cameraError}</p>
                          ) : (
                            <p className="text-xs text-gray-300">
                              Position face inside the circle, then tap Snap Photo
                            </p>
                          )}
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={capturePhoto}
                              disabled={Boolean(cameraError)}
                              className="flex items-center gap-1.5 bg-[#004d25] hover:bg-[#006331] text-white px-4 py-2 rounded-lg font-semibold text-xs cursor-pointer disabled:opacity-50"
                            >
                              <Camera size={14} /> Snap Photo
                            </button>
                            <button
                              type="button"
                              onClick={stopCamera}
                              className="bg-gray-700 hover:bg-gray-600 text-white px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center">
                          <div className="relative">
                            <div className="w-24 h-24 rounded-full bg-gray-100 border-2 border-dashed border-gray-300 flex items-center justify-center overflow-hidden">
                              {picture ? (
                                <img
                                  src={picture}
                                  alt="Agent preview"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <Upload className="text-gray-400" size={24} />
                              )}
                            </div>
                            {picture && (
                              <button
                                type="button"
                                onClick={() => setPicture("")}
                                aria-label="Remove photo"
                                className="absolute -top-1 -right-1 bg-red-500 hover:bg-red-600 text-white p-1 rounded-full shadow cursor-pointer"
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-2.5">
                            <button
                              type="button"
                              onClick={startCamera}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#004d25] text-white text-xs font-semibold rounded-lg hover:bg-[#006331] cursor-pointer"
                            >
                              <Camera size={13} /> Snap Photo
                            </button>
                            <label className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg cursor-pointer">
                              <Upload size={13} /> Upload File
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) handleImageUpload(file);
                                }}
                              />
                            </label>
                          </div>
                          <p className="text-[11px] text-gray-400 mt-1">Profile photo (optional)</p>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            First Name <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            value={firstName}
                            onChange={(e) => {
                              setFirstName(e.target.value);
                              setPersonalError("");
                            }}
                            className="w-full border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            placeholder="e.g. Adebayo"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Last Name <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            value={lastName}
                            onChange={(e) => {
                              setLastName(e.target.value);
                              setPersonalError("");
                            }}
                            className="w-full border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            placeholder="e.g. Ogunleye"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Phone Number <span className="text-red-500">*</span>
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="tel"
                            required
                            value={phone}
                            onChange={(e) => {
                              setPhone(normalizePhoneDisplay(e.target.value));
                              setPhoneCheck(null);
                              setIsPrefilledCompletion(false);
                              setPrefilledLocks({
                                state: false,
                                lga: false,
                                ward: false,
                                pu: false,
                              });
                              setPersonalError("");
                            }}
                            onBlur={() => {
                              if (phone.trim().length > 0) {
                                void verifyPhoneAvailability();
                              }
                            }}
                            className="flex-1 border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            placeholder="08031234567"
                          />
                          <button
                            type="button"
                            onClick={() => void verifyPhoneAvailability()}
                            disabled={isCheckingPhone || !phone.trim()}
                            className="px-3 py-2 bg-[#004d25]/10 hover:bg-[#004d25]/20 text-[#004d25] text-xs font-semibold rounded-lg border border-[#004d25]/25 disabled:opacity-50 cursor-pointer shrink-0"
                          >
                            {isCheckingPhone ? "Checking..." : "Check Phone"}
                          </button>
                        </div>
                        {isCheckingPhone ? (
                          <p className="mt-1 text-[11px] text-gray-500 flex items-center gap-1">
                            <Loader2 size={12} className="animate-spin" /> Checking phone number...
                          </p>
                        ) : phoneCheck &&
                          phoneCheck.checkedPhone === normalizePhoneDisplay(phone) ? (
                          phoneCheck.available ? (
                            <p className="mt-1 text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                              <Check size={12} className="shrink-0" />{" "}
                              {phoneCheck.prefilled
                                ? phoneCheck.message
                                : "Valid Nigerian number and available"}
                            </p>
                          ) : (
                            <p className="mt-1 text-[11px] text-red-600 font-medium flex items-center gap-1">
                              <AlertCircle size={12} className="shrink-0" /> {phoneCheck.message}
                            </p>
                          )
                        ) : null}
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Cadre / Role
                        </label>
                        <div className="flex items-center justify-between w-full border border-gray-200 rounded-lg px-3 py-2.5 bg-gray-50 text-sm text-gray-700">
                          <span className="font-semibold">Polling Unit Agent</span>
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500">
                            <Lock size={12} /> Locked
                          </span>
                        </div>
                      </div>

                      <div className="space-y-3 pt-2 border-t border-gray-100">
                        <div>
                          <div className="flex justify-between items-center mb-1">
                            <label className="block text-sm font-medium text-gray-700">
                              Password <span className="text-red-500">*</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                const autoPwd = generateStrongPassword(8);
                                setPassword(autoPwd);
                                setConfirmPassword(autoPwd);
                                setShowPassword(true);
                                setPersonalError("");
                              }}
                              className="text-xs text-[#004d25] hover:underline flex items-center gap-1 cursor-pointer font-medium"
                            >
                              <RefreshCw size={11} /> Auto Generate (8 chars)
                            </button>
                          </div>
                          <div className="relative">
                            <input
                              type={showPassword ? "text" : "password"}
                              required
                              autoComplete="new-password"
                              value={password}
                              onChange={(e) => {
                                setPassword(e.target.value);
                                setPersonalError("");
                              }}
                              placeholder="Min. 6 characters (e.g. Agent2027)"
                              className="w-full border border-gray-300 rounded-lg p-2.5 pr-10 text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((v) => !v)}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer p-1"
                              aria-label={showPassword ? "Hide password" : "Show password"}
                            >
                              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Confirm Password <span className="text-red-500">*</span>
                          </label>
                          <div className="relative">
                            <input
                              type={showConfirmPassword ? "text" : "password"}
                              required
                              autoComplete="new-password"
                              value={confirmPassword}
                              onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                setPersonalError("");
                              }}
                              placeholder="Confirm password"
                              className="w-full border border-gray-300 rounded-lg p-2.5 pr-10 text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowConfirmPassword((v) => !v)}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer p-1"
                              aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                            >
                              {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                          </div>
                        </div>

                        {password && (
                          <div className="space-y-1.5 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-gray-500 font-medium">Password Strength:</span>
                              <span className={cn("font-bold", strength.text)}>
                                {strength.label}
                              </span>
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
                                  password.length >= 6 ? "text-green-600" : "text-gray-400",
                                )}
                              >
                                <Check size={12} /> Min 6 chars
                              </span>
                              <span
                                className={cn(
                                  "flex items-center gap-1 font-medium",
                                  /[a-zA-Z]/.test(password) && /[0-9]/.test(password)
                                    ? "text-green-600"
                                    : "text-gray-400",
                                )}
                              >
                                <Check size={12} /> Letters & numbers
                              </span>
                              {confirmPassword && (
                                <span
                                  className={cn(
                                    "flex items-center gap-1 font-medium ml-auto",
                                    password === confirmPassword
                                      ? "text-green-600"
                                      : "text-red-500",
                                  )}
                                >
                                  {password === confirmPassword ? (
                                    <Check size={12} />
                                  ) : (
                                    <AlertCircle size={12} />
                                  )}
                                  {password === confirmPassword ? "Matches" : "Does not match"}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      {personalError && (
                        <div className="flex items-center gap-2 text-xs text-red-600 font-medium bg-red-50 p-2.5 rounded-lg border border-red-200">
                          <AlertCircle size={15} className="shrink-0" />
                          <span>{personalError}</span>
                        </div>
                      )}

                      <div className="pt-2 flex justify-end">
                        <button
                          type="button"
                          disabled={isCheckingPhone}
                          onClick={() => {
                            void handleProceedFromPersonal("bank");
                          }}
                          className="px-5 py-2.5 bg-[#004d25] hover:bg-[#006331] disabled:opacity-60 text-white text-sm font-semibold rounded-lg shadow-sm cursor-pointer flex items-center gap-1.5"
                        >
                          {isCheckingPhone ? (
                            <>
                              <Loader2 size={16} className="animate-spin" />
                              <span>Checking phone...</span>
                            </>
                          ) : (
                            <>
                              <span>Next: Bank Details</span>
                              <ChevronRight size={16} />
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {step === "bank" && (
                    <div className="space-y-4">
                      <div className="bg-blue-50/80 p-3.5 rounded-xl border border-blue-200/60 flex items-start gap-3">
                        <Landmark size={20} className="text-blue-600 shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <h2 className="text-xs font-bold text-gray-900">
                              Bank Account Details
                            </h2>
                            <span className="text-[10px] bg-blue-100 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full font-semibold">
                              Optional
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-600 mt-1">
                            Verified securely via our backend server. You can skip this step and
                            complete it later in the Payment section.
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              clearUnverifiedBank();
                              setStep("jurisdiction");
                            }}
                            className="mt-2 text-[11px] font-semibold text-blue-600 hover:text-blue-800 underline underline-offset-2 cursor-pointer"
                          >
                            Skip for now → Proceed to Jurisdiction
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Bank Name
                        </label>
                        <select
                          value={selectedBankCode}
                          onChange={(e) => {
                            const code = e.target.value;
                            setSelectedBankCode(code);
                            const selected = banksList.find((b) => b.code === code);
                            setBankName(selected?.name || "");
                            setIsAccountVerified(false);
                            setAccountName("");
                            setBankVerificationError("");
                          }}
                          disabled={isFetchingBanks}
                          className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                        >
                          <option value="">
                            {isFetchingBanks ? "Loading Nigerian banks..." : "-- Select Bank --"}
                          </option>
                          {banksList.map((b) => (
                            <option key={`${b.code}-${b.id}`} value={b.code}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Account Number
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            maxLength={10}
                            placeholder="10 digit account number"
                            value={accountNumber}
                            onChange={(e) => {
                              setAccountNumber(e.target.value.replace(/\D/g, "").slice(0, 10));
                              setIsAccountVerified(false);
                              setAccountName("");
                              setBankVerificationError("");
                            }}
                            className="flex-1 border border-gray-300 rounded-lg p-2.5 font-mono text-sm focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleVerifyBank}
                            disabled={
                              isVerifyingAccount || !selectedBankCode || accountNumber.length !== 10
                            }
                            className="px-4 py-2 bg-[#004d25] hover:bg-[#006331] disabled:opacity-50 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            {isVerifyingAccount ? (
                              <>
                                <Loader2 size={14} className="animate-spin" /> Verifying...
                              </>
                            ) : isAccountVerified ? (
                              <>
                                <Check size={14} className="text-green-300" /> Verified
                              </>
                            ) : (
                              "Verify"
                            )}
                          </button>
                        </div>
                      </div>

                      {isAccountVerified && accountName && (
                        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg flex items-start gap-2.5">
                          <CheckCircle size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                          <div className="flex-1">
                            <div className="flex items-center justify-between">
                              <p className="text-[11px] uppercase tracking-wider font-semibold text-emerald-800">
                                Verified Name
                              </p>
                              <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-1.5 py-0.5 rounded">
                                Name Matches
                              </span>
                            </div>
                            <p className="text-sm font-bold text-emerald-950 font-mono mt-0.5">
                              {accountName}
                            </p>
                          </div>
                        </div>
                      )}

                      {bankVerificationError && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-red-700 flex items-start gap-2">
                          <AlertCircle size={15} className="shrink-0 mt-0.5" />
                          <span>{bankVerificationError}</span>
                        </div>
                      )}

                      <div className="pt-2 flex justify-between items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setStep("personal")}
                          className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700 text-sm font-medium cursor-pointer flex items-center gap-1"
                        >
                          <ChevronLeft size={16} /> Back
                        </button>
                        <button
                          type="button"
                          onClick={handleNextFromBank}
                          className="px-5 py-2.5 bg-[#004d25] hover:bg-[#006331] text-white text-sm font-semibold rounded-lg shadow-sm cursor-pointer flex items-center gap-1.5"
                        >
                          <span>
                            {isAccountVerified ? "Next: Jurisdiction" : "Continue to Jurisdiction"}
                          </span>
                          <ChevronRight size={16} />
                        </button>
                      </div>
                    </div>
                  )}

                  {step === "jurisdiction" && (
                    <div className="space-y-4">
                      <div className="flex items-center gap-2 text-xs font-bold text-gray-800 uppercase tracking-wider pb-1 border-b border-gray-100">
                        <MapPin size={15} className="text-[#004d25]" />
                        <span>Select Your Polling Unit</span>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-sm font-medium text-gray-700">
                            State <span className="text-red-500">*</span>
                          </label>
                          {prefilledLocks.state && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500">
                              <Lock size={11} /> Locked
                            </span>
                          )}
                        </div>
                        <select
                          required
                          value={selectedState}
                          onChange={handleStateChange}
                          disabled={prefilledLocks.state}
                          className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-[#004d25] focus:outline-none disabled:bg-gray-100 disabled:text-gray-600"
                        >
                          <option value="">Select State...</option>
                          {states.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-sm font-medium text-gray-700">
                            Local Government Area (LGA) <span className="text-red-500">*</span>
                          </label>
                          {prefilledLocks.lga && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500">
                              <Lock size={11} /> Locked
                            </span>
                          )}
                        </div>
                        <select
                          required
                          value={selectedLga}
                          onChange={handleLgaChange}
                          disabled={!selectedState || prefilledLocks.lga}
                          className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-[#004d25] focus:outline-none disabled:bg-gray-100 disabled:text-gray-600"
                        >
                          <option value="">
                            {!selectedState
                              ? "Select State first..."
                              : lgas.length === 0 && loadingGeo
                                ? "Loading LGAs..."
                                : "Select LGA..."}
                          </option>
                          {lgas.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-sm font-medium text-gray-700">
                            Ward <span className="text-red-500">*</span>
                          </label>
                          {prefilledLocks.ward && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500">
                              <Lock size={11} /> Locked
                            </span>
                          )}
                        </div>
                        <select
                          required
                          value={selectedWard}
                          onChange={handleWardChange}
                          disabled={!selectedLga || prefilledLocks.ward}
                          className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-[#004d25] focus:outline-none disabled:bg-gray-100 disabled:text-gray-600"
                        >
                          <option value="">
                            {!selectedLga
                              ? "Select LGA first..."
                              : wards.length === 0 && loadingGeo
                                ? "Loading Wards..."
                                : "Select Ward..."}
                          </option>
                          {wards.map((w) => {
                            const wardNo = w.ward_number
                              ? `${String(w.ward_number).padStart(2, "0")} - `
                              : "";
                            return (
                              <option key={w.id} value={w.id}>
                                {wardNo}
                                {w.name}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Polling Unit (PU) <span className="text-red-500">*</span>
                        </label>
                        <select
                          required
                          value={selectedPu}
                          onChange={(e) => {
                            setSelectedPu(e.target.value);
                            setJurisdictionError("");
                          }}
                          disabled={!selectedWard}
                          className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-[#004d25] focus:outline-none disabled:bg-gray-100 disabled:text-gray-400"
                        >
                          <option value="">
                            {!selectedWard
                              ? "Select Ward first..."
                              : pus.length === 0 && loadingGeo
                                ? "Loading Polling Units..."
                                : pus.length === 0
                                  ? "No polling units found for this ward"
                                  : `Select Polling Unit (${pus.length} available)...`}
                          </option>
                          {pus.map((p) => {
                            const puNo = p.no
                              ? String(p.no).padStart(3, "0")
                              : p.puId
                                ? p.puId.split("-").pop()
                                : "";
                            return (
                              <option key={p.id} value={p.id}>
                                {puNo ? `${puNo} - ${p.name}` : p.name}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      {!isPrefilledCompletion && (
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Admin Confirmation Code{" "}
                            {selectedState === "24" && <span className="text-red-500">*</span>}
                          </label>
                          <input
                            type="text"
                            required={selectedState === "24"}
                            value={confirmationCode}
                            onChange={(e) => {
                              setConfirmationCode(e.target.value);
                              setJurisdictionError("");
                            }}
                            className="w-full border border-gray-300 rounded-lg p-2.5 text-sm font-mono focus:ring-2 focus:ring-[#004d25] focus:outline-none"
                            placeholder="Code from Ward, LGA, or State Admin"
                          />
                          <p className="mt-1 text-[11px] text-gray-500">
                            {selectedState === "24"
                              ? "Compulsory for new Lagos registrations: enter the authorization code from your Ward, LGA, or State Admin."
                              : "Enter the authorization code provided by your Ward, LGA, or State Admin."}
                          </p>
                        </div>
                      )}

                      {jurisdictionError && (
                        <div className="flex items-center gap-2 text-xs text-red-600 font-medium bg-red-50 p-2.5 rounded-lg border border-red-200">
                          <AlertCircle size={15} className="shrink-0" />
                          <span>{jurisdictionError}</span>
                        </div>
                      )}

                      <div className="pt-2 flex justify-between items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setStep("bank")}
                          className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700 text-sm font-medium cursor-pointer flex items-center gap-1"
                        >
                          <ChevronLeft size={16} /> Back
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (validateJurisdictionStep()) setStep("whatsapp");
                          }}
                          className="px-5 py-2.5 bg-[#004d25] hover:bg-[#006331] text-white text-sm font-semibold rounded-lg shadow-sm cursor-pointer flex items-center gap-1.5"
                        >
                          <span>Review & Finish</span>
                          <ChevronRight size={16} />
                        </button>
                      </div>
                    </div>
                  )}

                  {step === "whatsapp" && (
                    <div className="space-y-4">
                      <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-1">
                        <h2 className="text-xs font-bold uppercase text-emerald-800 tracking-wider flex items-center gap-1.5">
                          <MessageSquare size={15} />
                          WhatsApp Connection (After Sign In)
                        </h2>
                        <p className="text-xs text-emerald-700">
                          For your security, WhatsApp pairing is connected inside your dashboard
                          right after you complete registration and sign in.
                        </p>
                      </div>

                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-sm space-y-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">
                          Registration Summary
                        </h3>
                        <div className="flex justify-between gap-2">
                          <span className="text-gray-500">Name</span>
                          <span className="font-semibold text-gray-900">
                            {firstName.trim()} {lastName.trim()}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-gray-500">Phone</span>
                          <span className="font-mono font-semibold text-gray-900">
                            {normalizePhoneDisplay(phone)}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-gray-500">Role</span>
                          <span className="text-xs font-bold bg-emerald-100 text-[#004d25] px-2 py-0.5 rounded-full">
                            Polling Unit Agent
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-gray-500">Bank Account</span>
                          <span className="font-medium text-gray-900 text-right">
                            {isAccountVerified ? `${bankName} • ${accountNumber}` : "Skipped"}
                          </span>
                        </div>
                        <div className="border-t border-gray-200 pt-2 text-xs text-gray-600 space-y-1">
                          <p>
                            <strong className="text-gray-800">State:</strong> {selectedStateName}
                          </p>
                          <p>
                            <strong className="text-gray-800">LGA:</strong> {selectedLgaName}
                          </p>
                          <p>
                            <strong className="text-gray-800">Ward:</strong> {selectedWardName}
                          </p>
                          <p>
                            <strong className="text-gray-800">Polling Unit:</strong>{" "}
                            {selectedPuName}
                          </p>
                        </div>
                      </div>

                      <div className="pt-2 flex justify-between items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setStep("jurisdiction")}
                          disabled={isSubmitting}
                          className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700 text-sm font-medium cursor-pointer flex items-center gap-1 disabled:opacity-50"
                        >
                          <ChevronLeft size={16} /> Back
                        </button>
                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold text-[#004d25] bg-[#d4af37] hover:bg-[#c4a030] disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2 shadow-sm transition-all"
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 size={16} className="animate-spin" /> Registering...
                            </>
                          ) : (
                            <>
                              <Check size={16} /> Complete Registration
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </form>

                <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 text-center text-xs text-gray-600">
                  Already registered?{" "}
                  <Link to="/" className="font-semibold text-[#004d25] hover:underline">
                    Sign in here
                  </Link>
                </div>
              </>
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
            Designed & Powered By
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
