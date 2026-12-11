const crypto = require("crypto");

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getAppPassword() {
  return String(process.env.APP_PASSWORD || "").trim();
}

function isAuthEnabled() {
  return getAppPassword().length > 0;
}

function timingSafeEqualStrings(a, b) {
  const hashA = crypto.createHash("sha256").update(String(a || "")).digest();
  const hashB = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifyPassword(candidate) {
  const expected = getAppPassword();
  if (!expected || typeof candidate !== "string") {
    return false;
  }
  return timingSafeEqualStrings(candidate, expected);
}

function signPayload(payloadB64, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");
}

function issueAuthToken(ttlMs = TOKEN_TTL_MS) {
  const secret = getAppPassword();
  if (!secret) {
    return null;
  }

  const now = Date.now();
  const payload = {
    iat: now,
    exp: now + ttlMs
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = signPayload(payloadB64, secret);

  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(payload.exp).toISOString()
  };
}

function verifyAuthToken(token) {
  const secret = getAppPassword();
  if (!secret || typeof token !== "string") {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return false;
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = signPayload(payloadB64, secret);

  const bufProvided = Buffer.from(providedSig, "utf8");
  const bufExpected = Buffer.from(expectedSig, "utf8");
  if (
    bufProvided.length !== bufExpected.length ||
    !crypto.timingSafeEqual(bufProvided, bufExpected)
  ) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    );
    if (!parsed || typeof parsed.exp !== "number") {
      return false;
    }
    return Date.now() <= parsed.exp;
  } catch (e) {
    return false;
  }
}

function extractBearerToken(req) {
  const header = req.headers?.authorization || "";
  if (typeof header !== "string") return "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function requireAuth(req, res, next) {
  if (!isAuthEnabled()) {
    return next();
  }

  const token = extractBearerToken(req);
  if (!verifyAuthToken(token)) {
    return res.status(401).json({
      success: false,
      error: "Authentication required"
    });
  }

  return next();
}

module.exports = {
  isAuthEnabled,
  verifyPassword,
  issueAuthToken,
  verifyAuthToken,
  extractBearerToken,
  requireAuth
};
