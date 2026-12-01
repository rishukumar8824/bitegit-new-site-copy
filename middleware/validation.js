const MONGO_OBJECT_ID_REGEX = /^[a-f\d]{24}$/i;

function stripHtml(str) {
  return str
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/\bon\w+\s*=\s*(['"]?)[^'">\s]*/gi, '')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/data\s*:(?!image\/[a-zA-Z])/gi, '')
    .replace(/<[^>]+>/g, '')
    .trim();
}

// A base64 image data: URI (deposit/withdrawal proof screenshots, etc) has no meaningful
// HTML/script surface to strip — it's opaque binary data, only ever consumed via an
// <img src="..."> attribute, never parsed as markup. Running the HTML-stripping regexes
// below over a multi-hundred-KB base64 blob is wasted work at best; at worst, a chance
// substring match (e.g. the \bon\w+=... event-handler pattern hitting near the base64
// padding) silently truncates the payload, corrupting the image with no visible error
// anywhere in the request/response cycle. Recognize and pass these through untouched.
const DATA_IMAGE_URI_REGEX = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/;
// The same holds for the KYC face video. Stripping it removed the leading "data:",
// so every video was thrown away before the route saw it.
const DATA_VIDEO_URI_REGEX = /^data:video\/(mp4|webm|quicktime);base64,[A-Za-z0-9+/=]+$/;

function sanitizeValue(input) {
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeValue(item));
  }

  if (input && typeof input === 'object') {
    const cleaned = {};
    for (const [key, value] of Object.entries(input)) {
      if (!key || key.startsWith('$') || key.includes('.')) {
        continue;
      }
      cleaned[key] = sanitizeValue(value);
    }
    return cleaned;
  }

  if (typeof input === 'string') {
    if (DATA_IMAGE_URI_REGEX.test(input) || DATA_VIDEO_URI_REGEX.test(input)) {
      return input;
    }
    return stripHtml(input);
  }

  return input;
}

function sanitizeRequestPayload(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeValue(req.query);
  }
  if (req.params && typeof req.params === 'object') {
    req.params = sanitizeValue(req.params);
  }
  return next();
}

function readField(req, source, field) {
  const bucket = req[source];
  if (!bucket || typeof bucket !== 'object') {
    return '';
  }
  return bucket[field];
}

function validationRules() {
  return {
    required(field, source = 'body', label = field) {
      return (req) => {
        const value = readField(req, source, field);
        const normalized = typeof value === 'string' ? value.trim() : value;
        if (normalized === undefined || normalized === null || normalized === '') {
          return `${label} is required.`;
        }
        return null;
      };
    },

    email(field, source = 'body', label = field) {
      return (req) => {
        const value = String(readField(req, source, field) || '')
          .trim()
          .toLowerCase();
        if (!value) {
          return `${label} is required.`;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          return `${label} must be a valid email.`;
        }
        return null;
      };
    },

    amount(field, source = 'body', label = field) {
      return (req) => {
        const value = Number(readField(req, source, field));
        if (!Number.isFinite(value) || value <= 0) {
          return `${label} must be greater than 0.`;
        }
        return null;
      };
    },

    mongoObjectId(field, source = 'params', label = field) {
      return (req) => {
        const value = String(readField(req, source, field) || '').trim();
        if (!value) {
          return `${label} is required.`;
        }
        if (!MONGO_OBJECT_ID_REGEX.test(value)) {
          return `${label} must be a valid Mongo ObjectId.`;
        }
        return null;
      };
    }
  };
}

function validateRequest(rules = []) {
  return (req, res, next) => {
    const errors = [];
    for (const rule of rules) {
      if (typeof rule !== 'function') {
        continue;
      }
      const error = rule(req);
      if (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: 'Validation failed.',
        errors
      });
    }

    return next();
  };
}

module.exports = {
  sanitizeRequestPayload,
  validateRequest,
  validationRules,
  MONGO_OBJECT_ID_REGEX
};
