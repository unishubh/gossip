import { formatCsvCell } from "./formatters.js";

export function extractTemplateSchema(template) {
  if (!template) {
    return {
      parameterFormat: "POSITIONAL",
      paramCount: 0,
      paramNames: [],
      exampleParams: [],
      hasHeaderParam: false,
      header: {
        format: "NONE",
        text: "",
        params: [],
        hasDynamicParam: false,
        paramKey: null,
        example: ""
      },
      bodyText: "",
      footerText: "",
      buttons: [],
      dynamicButtons: [],
      unsupportedReasons: []
    };
  }

  const parameterFormat = String(
    template.parameterFormat || template.parameter_format || "POSITIONAL"
  ).toUpperCase();

  const schema = template.schema || template;
  const rawHeader = schema.header || template.header || null;
  const headerParams = Array.isArray(rawHeader?.params) ? rawHeader.params : [];
  const headerFirstParam = headerParams[0] || null;
  const hasDynamicHeaderParam = Boolean(
    rawHeader?.hasDynamicParam || headerParams.length > 0
  );

  const header = rawHeader
    ? {
        format: String(rawHeader.format || "NONE").toUpperCase(),
        text: rawHeader.text || "",
        params: headerParams,
        hasDynamicParam: hasDynamicHeaderParam,
        paramKey: rawHeader.paramKey || headerFirstParam?.key || null,
        example: rawHeader.example || headerFirstParam?.example || "",
        exampleHandle: rawHeader.exampleHandle || null
      }
    : {
        format: "NONE",
        text: "",
        params: [],
        hasDynamicParam: false,
        paramKey: null,
        example: ""
      };

  const bodyParams = Array.isArray(schema.body?.params)
    ? schema.body.params
    : null;

  const paramNames = bodyParams
    ? bodyParams.map((p, idx) =>
        p?.key ? String(p.key) : String(p?.index ?? idx + 1)
      )
    : Array.isArray(template.paramNames)
      ? template.paramNames
      : [];

  const exampleParams = bodyParams
    ? bodyParams.map((p) => (p?.example ? String(p.example) : ""))
    : Array.isArray(template.exampleParams)
      ? template.exampleParams
      : [];

  const paramCount = bodyParams
    ? bodyParams.length
    : typeof template.paramCount === "number"
      ? template.paramCount
      : paramNames.length;

  const buttons = Array.isArray(schema.buttons)
    ? schema.buttons
    : Array.isArray(template.buttons)
      ? template.buttons
      : [];
  const dynamicButtons = buttons.filter(
    (btn) => btn && btn.hasDynamicParam === true
  );

  const unsupportedReasons = Array.isArray(schema.unsupportedFeatures)
    ? schema.unsupportedFeatures
    : Array.isArray(template.unsupportedReasons)
      ? template.unsupportedReasons
      : [];

  return {
    parameterFormat,
    paramCount,
    paramNames,
    exampleParams,
    hasHeaderParam: Boolean(template.hasHeaderParam || hasDynamicHeaderParam),
    header,
    bodyText: schema.body?.text ?? template.bodyText ?? "",
    footerText: schema.footer?.text ?? template.footerText ?? "",
    buttons,
    dynamicButtons,
    unsupportedReasons
  };
}

export function buildTemplateSampleCsv(template) {
  const schema = extractTemplateSchema(template);
  const isNamed = schema.parameterFormat === "NAMED";
  const count = schema.paramCount;

  const paramHeaders = Array.from({ length: count }, (_, idx) =>
    isNamed && schema.paramNames[idx]
      ? schema.paramNames[idx]
      : `param${idx + 1}`
  );

  const row1Values = Array.from({ length: count }, (_, idx) => {
    const ex = schema.exampleParams[idx];
    return ex || `Sample ${idx + 1}`;
  });
  const row2Values = Array.from({ length: count }, (_, idx) => {
    const ex = schema.exampleParams[idx];
    return ex ? `${ex} #2` : `Value ${idx + 1}`;
  });

  const headers = ["phone", ...paramHeaders].map(formatCsvCell).join(",");
  const row1 = ["9876543210", ...row1Values].map(formatCsvCell).join(",");
  const row2 = ["919123456789", ...row2Values].map(formatCsvCell).join(",");
  return `${headers}\n${row1}\n${row2}`;
}

export function isValidHttpsUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function validateHeaderConfigClient(header, headerState, parameterFormat) {
  const fmt = String(header?.format || "NONE").toUpperCase();
  if (fmt === "NONE") return null;

  if (["IMAGE", "VIDEO", "DOCUMENT"].includes(fmt)) {
    const link = headerState?.mediaLink?.trim() || "";
    if (!link) {
      return `Please enter an HTTPS ${fmt.toLowerCase()} URL for this template header.`;
    }
    if (!isValidHttpsUrl(link)) {
      return "Header media URL must be a valid https:// link.";
    }
    return null;
  }

  const hasDynamicText = Boolean(
    header?.hasDynamicParam ||
      (Array.isArray(header?.params) && header.params.length > 0)
  );
  if (fmt === "TEXT" && hasDynamicText) {
    const val = headerState?.text?.trim() || "";
    if (!val) {
      return "Please provide the header text parameter required by this template.";
    }
    const resolvedParamKey = header?.paramKey || header?.params?.[0]?.key || null;
    if (parameterFormat === "NAMED" && !resolvedParamKey) {
      return "Template schema is missing header parameter_name.";
    }
  }

  return null;
}
