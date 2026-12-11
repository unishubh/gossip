const { parse } = require("csv-parse/sync");
const { normalizePhoneNumber } = require("./phone");

function isHeaderRow(row) {
  if (!Array.isArray(row)) {
    return false;
  }

  const normalized = row.map((value) => String(value || "").trim().toLowerCase());
  return normalized[0] === "phone";
}

function getParamColumnIndexes(headerRow) {
  return headerRow.reduce((indexes, value, index) => {
    const normalized = String(value || "").trim().toLowerCase();

    if (/^param\d+$/.test(normalized)) {
      indexes.push(index);
    }

    return indexes;
  }, []);
}

function resolveParamMapping(firstRow, hasHeaderRow, options = {}) {
  const parameterFormat = String(options.parameterFormat || "POSITIONAL").toUpperCase();
  const paramNames = Array.isArray(options.paramNames) ? options.paramNames : [];
  const expectedParamCount =
    Number.isInteger(options.expectedParamCount) && options.expectedParamCount >= 0
      ? options.expectedParamCount
      : paramNames.length;

  if (options.hasExpectedSchema && expectedParamCount === 0) {
    return {
      paramColumnIndexes: [],
      missingColumns: []
    };
  }

  if (!hasHeaderRow) {
    const indexes = firstRow.slice(1).map((_, index) => index + 1);
    const missingColumns = [];

    if (expectedParamCount > indexes.length) {
      for (let i = indexes.length; i < expectedParamCount; i += 1) {
        missingColumns.push(
          parameterFormat === "NAMED" && paramNames[i]
            ? paramNames[i]
            : `param${i + 1}`
        );
      }
    }

    return {
      paramColumnIndexes:
        expectedParamCount > 0 ? indexes.slice(0, expectedParamCount) : indexes,
      missingColumns
    };
  }

  const headerIndexMap = new Map();
  firstRow.forEach((col, index) => {
    const key = String(col || "").trim().toLowerCase();
    if (key && !headerIndexMap.has(key)) {
      headerIndexMap.set(key, index);
    }
  });

  if (parameterFormat === "NAMED" && paramNames.length > 0) {
    const paramColumnIndexes = [];
    const missingColumns = [];

    paramNames.forEach((name, idx) => {
      const normalizedName = String(name || "").trim().toLowerCase();
      const positionalFallback = `param${idx + 1}`;
      if (headerIndexMap.has(normalizedName)) {
        paramColumnIndexes.push(headerIndexMap.get(normalizedName));
      } else if (headerIndexMap.has(positionalFallback)) {
        paramColumnIndexes.push(headerIndexMap.get(positionalFallback));
      } else {
        missingColumns.push(name);
      }
    });

    return { paramColumnIndexes, missingColumns };
  }

  if (expectedParamCount > 0) {
    const paramColumnIndexes = [];
    const missingColumns = [];

    for (let i = 1; i <= expectedParamCount; i += 1) {
      const colName = `param${i}`;
      if (headerIndexMap.has(colName)) {
        paramColumnIndexes.push(headerIndexMap.get(colName));
      } else {
        missingColumns.push(colName);
      }
    }

    return { paramColumnIndexes, missingColumns };
  }

  if (options.includeAllColumns) {
    return {
      paramColumnIndexes: firstRow.slice(1).map((_, index) => index + 1),
      missingColumns: []
    };
  }

  return {
    paramColumnIndexes: getParamColumnIndexes(firstRow),
    missingColumns: []
  };
}

function parseCampaignCsvFile(content, options = {}) {
  const records = parse(content, {
    skip_empty_lines: true,
    trim: true,
    bom: true
  });

  if (!records.length) {
    return {
      total: 0,
      hasHeaderRow: false,
      headers: [],
      headerWarning: null,
      missingColumns: [],
      validRows: [],
      invalidRows: []
    };
  }

  const hasHeaderRow = isHeaderRow(records[0]);
  const headers = hasHeaderRow
    ? records[0].map((v) => String(v || "").trim())
    : [];
  let headerWarning = null;

  if (!hasHeaderRow) {
    const firstCell = String(records[0][0] || "").trim();
    if (firstCell && /[a-zA-Z]/.test(firstCell)) {
      headerWarning = `First column header is "${firstCell}" instead of "phone" — Row 1 was treated as contact data.`;
    }
  }

  const { paramColumnIndexes, missingColumns } = resolveParamMapping(
    records[0],
    hasHeaderRow,
    options
  );
  const rows = hasHeaderRow ? records.slice(1) : records;
  const validRows = [];
  const invalidRows = [];

  rows.forEach((row, index) => {
    const rowNumber = hasHeaderRow ? index + 2 : index + 1;
    const rawPhone = row[0];
    const phone = normalizePhoneNumber(rawPhone, options.defaultCountryCode);
    const params = paramColumnIndexes.map((columnIndex) => {
      const value = row[columnIndex];
      return value === undefined || value === null ? "" : String(value);
    });

    if (!phone) {
      invalidRows.push({
        row: rowNumber,
        phone: rawPhone,
        params,
        reason: "Invalid phone number"
      });
      return;
    }

    validRows.push({
      phone,
      params
    });
  });

  return {
    total: rows.length,
    hasHeaderRow,
    headers,
    headerWarning,
    missingColumns,
    validRows,
    invalidRows
  };
}

module.exports = {
  parseCampaignCsvFile
};
