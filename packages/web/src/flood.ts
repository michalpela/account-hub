import type { Request, RequestHandler, Response } from 'express'
import { rateLimit } from 'express-rate-limit'

/**
 * A coarse limit on all requests from one IP address, kept in memory.
 * It protects the database from floods; the hub keeps its stricter login limits in the database.
 */
export function floodLimit(onLimit: (req: Request, res: Response) => void, limit = 300, windowMs = 60_000): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429)
      onLimit(req, res)
    },
  })
}
