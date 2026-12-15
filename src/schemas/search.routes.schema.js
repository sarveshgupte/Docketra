const { z } = require('./common');

module.exports = {
  'GET /': {
    query: z.object({
      q: z.string().trim().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }).passthrough(),
  },
};
