const DEFAULT_COUNTRY_CODE = "91";

/**
 * Strips non-digit characters and prepends default country code (91)
 * for 10-digit local numbers (or 11-digit numbers with a leading 0).
 */
function normalizePhoneNumber(phoneNumber) {
  if (phoneNumber === undefined || phoneNumber === null) {
    return null;
  }

  let normalized = String(phoneNumber).replace(/\D/g, "");

  if (normalized.length === 11 && normalized.startsWith("0")) {
    normalized = normalized.slice(1);
  }

  if (normalized.length === 10) {
    normalized = `${DEFAULT_COUNTRY_CODE}${normalized}`;
  }

  if (normalized.length < 10 || normalized.length > 15) {
    return null;
  }

  return normalized;
}

module.exports = {
  normalizePhoneNumber
};
