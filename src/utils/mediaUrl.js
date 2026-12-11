const net = require("net");
const { WhatsAppApiError } = require("../services/whatsappService");

function parseIpv6Hextets(ip) {
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  const zoneIdx = clean.indexOf("%");
  const noZone = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;

  const halves = noZone.split("::");
  if (halves.length > 2) return null;

  const parseSegmentList = (segStr) => {
    if (!segStr) return [];
    const parts = segStr.split(":");
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.includes(".")) {
        if (i !== parts.length - 1) return null;
        const octets = part.split(".").map(Number);
        if (
          octets.length !== 4 ||
          octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
        ) {
          return null;
        }
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };

  const left = parseSegmentList(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSegmentList(halves[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array(missing).fill(0), ...right];
}

function isDisallowedIpv4Octets(octets) {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true; // Multicast & reserved/broadcast
  return false;
}

function isPrivateOrDisallowedIp(ip) {
  if (!ip) return true;
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  const ipVersion = net.isIP(clean);

  if (ipVersion === 4) {
    const octets = clean.split(".").map(Number);
    return isDisallowedIpv4Octets(octets);
  }

  if (ipVersion === 6) {
    const hextets = parseIpv6Hextets(clean);
    if (!hextets) return true;

    const isAllZeroPrefix = hextets.slice(0, 6).every((h) => h === 0);
    // :: and ::1
    if (isAllZeroPrefix && hextets[6] === 0 && (hextets[7] === 0 || hextets[7] === 1)) {
      return true;
    }

    // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
    const isIpv4Mapped =
      hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff;
    const isIpv4Compatible = hextets.slice(0, 6).every((h) => h === 0);
    const isNat64 =
      hextets[0] === 0x0064 &&
      hextets[1] === 0xff9b &&
      hextets.slice(2, 6).every((h) => h === 0);

    if (isIpv4Mapped || isIpv4Compatible || isNat64) {
      const octets = [
        (hextets[6] >> 8) & 0xff,
        hextets[6] & 0xff,
        (hextets[7] >> 8) & 0xff,
        hextets[7] & 0xff
      ];
      return isDisallowedIpv4Octets(octets);
    }

    const first = hextets[0];
    // fc00::/7 (ULA)
    if ((first & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((first & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((first & 0xff00) === 0xff00) return true;

    return false;
  }

  return false;
}

function validateMediaHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new WhatsAppApiError("Media header HTTPS URL is required", {
      statusCode: 400
    });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (e) {
    throw new WhatsAppApiError("Media header URL is not a valid URL", {
      statusCode: 400
    });
  }

  if (parsed.protocol !== "https:") {
    throw new WhatsAppApiError("Media header URL must use https://", {
      statusCode: 400
    });
  }

  if (parsed.username || parsed.password) {
    throw new WhatsAppApiError(
      "Media header URL cannot contain embedded credentials",
      { statusCode: 400 }
    );
  }

  const normalizedHost = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (
    !normalizedHost ||
    normalizedHost === "localhost" ||
    normalizedHost.endsWith(".localhost") ||
    normalizedHost.endsWith(".local") ||
    normalizedHost.endsWith(".internal")
  ) {
    throw new WhatsAppApiError("Media header URL must point to a public host", {
      statusCode: 400
    });
  }

  const strippedIp = normalizedHost.replace(/^\[|\]$/g, "");
  const ipVersion = net.isIP(strippedIp);
  if (ipVersion) {
    if (isPrivateOrDisallowedIp(strippedIp)) {
      throw new WhatsAppApiError(
        "Media header URL cannot target a private or reserved IP address",
        { statusCode: 400 }
      );
    }
  } else if (!normalizedHost.includes(".")) {
    throw new WhatsAppApiError(
      "Media header URL must use a public fully-qualified domain name",
      { statusCode: 400 }
    );
  }

  return parsed.toString();
}

module.exports = {
  isPrivateOrDisallowedIp,
  validateMediaHttpsUrl
};
