const express = require("express");
const {
  isAuthEnabled,
  verifyPassword,
  issueAuthToken,
  verifyAuthToken,
  extractBearerToken
} = require("../middleware/auth");

const router = express.Router();

router.get("/status", (req, res) => {
  const authEnabled = isAuthEnabled();
  const token = extractBearerToken(req);
  const authenticated = !authEnabled || verifyAuthToken(token);

  return res.status(200).json({
    success: true,
    authEnabled,
    authenticated
  });
});

router.post("/login", (req, res) => {
  if (!isAuthEnabled()) {
    return res.status(200).json({
      success: true,
      authEnabled: false,
      token: null,
      expiresAt: null
    });
  }

  const { password } = req.body || {};
  if (!verifyPassword(password)) {
    return res.status(401).json({
      success: false,
      error: "Invalid passcode"
    });
  }

  const issued = issueAuthToken();
  return res.status(200).json({
    success: true,
    authEnabled: true,
    token: issued.token,
    expiresAt: issued.expiresAt
  });
});

module.exports = router;
