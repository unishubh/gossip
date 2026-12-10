const DEFAULT_COUNTRY_CODE = "91";

/**
 * Strips non-digit characters and prepends defaultCountryCode
 * for 10-digit local numbers (or 11-digit numbers with a leading 0).
 */
function normalizePhoneNumber(phoneNumber, defaultCountryCode = DEFAULT_COUNTRY_CODE) {
  if (phoneNumber === undefined || phoneNumber === null) {
    return null;
  }

  let normalized = String(phoneNumber).replace(/\D/g, "");
  const cleanCountryCode =
    defaultCountryCode === undefined || defaultCountryCode === null
      ? DEFAULT_COUNTRY_CODE
      : String(defaultCountryCode).replace(/\D/g, "");

  if (cleanCountryCode) {
    if (normalized.length === 11 && normalized.startsWith("0")) {
      normalized = normalized.slice(1);
    }

    if (normalized.length === 10) {
      normalized = `${cleanCountryCode}${normalized}`;
    }
  }

  if (normalized.length < 10 || normalized.length > 15) {
    return null;
  }

  return normalized;
}

module.exports = {
  normalizePhoneNumber,
  DEFAULT_COUNTRY_CODE
};
