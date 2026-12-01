import { Router, type Request } from "express";
import { z } from "zod";
import { getVerifiedAdminAccessToken } from "../middleware/auth";
import { readSessionCookie, sessionResponse } from "../middleware/browserSession";
import { authLimiter } from "../middleware/rateLimiters";
import { createSupabaseAuthClient } from "../lib/supabaseAuth";
import { supabaseAdmin } from "../lib/supabase";
import { readVerifiedTokenClaims } from "../lib/verifySupabaseJwt";
import { ApiError } from "../utils/apiError";
import { asyncHandler } from "../utils/asyncHandler";

const adminMfa = Router();
const refresh = z.object({ refreshToken: z.string().min(1).optional() });

const getFactors = async (userId: string) => {
  const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId });
  if (error) throw new ApiError(502, "Couldn’t load your authenticator settings", "MFA_UNAVAILABLE");
  return data.factors.filter((factor) => factor.status === "verified");
};

const createSessionClient = async (req: Request, nativeRefresh?: string) => {
  const token = getVerifiedAdminAccessToken(req);
  const refreshToken = readSessionCookie(req, "refresh") ?? nativeRefresh;
  if (!refreshToken) throw new ApiError(401, "Sign in again to verify your authenticator", "UNAUTHORIZED");
  const client = createSupabaseAuthClient();
  const { data, error } = await client.auth.setSession({ access_token: token, refresh_token: refreshToken });
  if (error || data.user?.id !== req.auth?.uid) throw new ApiError(401, "Sign in again to verify your authenticator", "UNAUTHORIZED");
  return client;
};

adminMfa.get("/", asyncHandler(async (req, res) => {
  const token = getVerifiedAdminAccessToken(req);
  const factors = (await getFactors(req.auth!.uid)).filter((factor) => factor.factor_type === "totp");
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, data: { verified: readVerifiedTokenClaims(token)?.aal === "aal2", factors: factors.map(({ id, friendly_name }) => ({ id, name: friendly_name })) } });
}));

adminMfa.post("/enroll", authLimiter, asyncHandler(async (req, res) => {
  const token = getVerifiedAdminAccessToken(req);
  if ((await getFactors(req.auth!.uid)).length && readVerifiedTokenClaims(token)?.aal !== "aal2") {
    throw new ApiError(403, "Verify your existing authenticator before adding another", "ADMIN_MFA_REQUIRED");
  }
  const { refreshToken } = refresh.parse(req.body ?? {});
  const client = await createSessionClient(req, refreshToken);
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", issuer: "NLBB", friendlyName: "NLBB Admin" });
  if (error || !data?.totp) throw new ApiError(400, "Couldn’t set up an authenticator. Try again or contact your administrator.", "MFA_ENROLL_FAILED");
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, data: { factorId: data.id, secret: data.totp.secret } });
}));

adminMfa.post("/verify", authLimiter, asyncHandler(async (req, res) => {
  const { factorId, code, refreshToken } = refresh.extend({ factorId: z.string().uuid(), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const client = await createSessionClient(req, refreshToken);
  const { data, error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
  if (error || !data || readVerifiedTokenClaims(data.access_token)?.aal !== "aal2") {
    throw new ApiError(400, "That code couldn’t be verified. Check your authenticator and try again.", "MFA_CODE_INVALID");
  }
  res.json({ success: true, data: sessionResponse(req, res, {
    accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in,
  }) });
}));

export { adminMfa };
