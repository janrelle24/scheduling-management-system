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

// ---- Account recovery (Feature 3) ----
// forgot-password: the frontend's messages for a missing or malformed email. A WELL-FORMED unknown email is NOT an
// error: the answer is the same for every well-formed address.
export const forgotPasswordSchema = z.object({
    email: z
        .string({ error: 'Enter your work email.' })
        .trim()
        .min(1, 'Enter your work email.')
        .max(255, 'Enter a valid email address.')
        .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.'),
})

  // Deliberately lenient: a missing or odd token or password is handled by the service in the right ORDER
  // (the link is checked before the password rule), so these only keep the types sane.
export const checkResetTokenSchema = z.object({ token: z.string().max(500).optional() })
export const resetPasswordSchema = z.object({
    token: z.string().max(500).optional(),
    newPassword: z.string().max(1000).optional(),
})
