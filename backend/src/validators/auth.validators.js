import { z } from 'zod'

// Messages match the frontend's validateSignIn so a rejected request reads the same either way.
// The password is NOT trimmed (spaces can be part of it). The 1,000-character cap only stops
// someone sending enormous inputs to be hashed.
export const loginSchema = z.object({
    email: z
        .string({ error: 'Enter your email.' })
        .trim()
        .min(1, 'Enter your email.')
        .max(255, 'Enter a valid email address.')
        .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.'),
    password: z
        .string({ error: 'Enter your password.' })
        .min(1, 'Enter your password.')
        .max(1000, 'Enter your password.'),
})
