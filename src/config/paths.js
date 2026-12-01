const fs = require("fs");
const path = require("path");

function resolveDataDirectory() {
  const configuredDir =
    process.env.DATA_DIR ||
    process.env.RAILWAY_VOLUME_MOUNT_PATH ||
    path.join(process.cwd(), "data");

  return path.resolve(configuredDir);
}

const dataDirectory = resolveDataDirectory();

function ensureDataDirectory() {
  if (!fs.existsSync(dataDirectory)) {
    fs.mkdirSync(dataDirectory, { recursive: true });
  }

  return dataDirectory;
}

module.exports = {
  dataDirectory,
  ensureDataDirectory
};
