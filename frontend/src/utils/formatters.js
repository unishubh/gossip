export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatRelativeSchedule(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `Scheduled for ${formatDate(value)}`;
}

export function truncateId(id, len = 8) {
  if (!id) return "—";
  const str = String(id);
  return str.length > len ? `${str.slice(0, len)}…` : str;
}

export function formatDeliveryRate(delivered, failed) {
  const totalDecided = (Number(delivered) || 0) + (Number(failed) || 0);
  if (totalDecided <= 0) return "—";
  return `${Math.round(((Number(delivered) || 0) / totalDecided) * 100)}%`;
}

export function formatCsvCell(value) {
  const str = String(value ?? "");
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function normalizeDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function normalizePhonePreview(phone, defaultCountryCode = "91") {
  const digits = normalizeDigits(phone);
  if (!digits) return "";
  const cleanCC = normalizeDigits(defaultCountryCode) || "91";
  if (digits.length === 11 && digits.startsWith("0")) {
    return `${cleanCC}${digits.slice(1)}`;
  }
  if (digits.length === 10) {
    return `${cleanCC}${digits}`;
  }
  return digits;
}

export function getLocalDateTimeMin() {
  const now = new Date(Date.now() + 60_000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(
    now.getHours()
  )}:${pad(now.getMinutes())}`;
}
