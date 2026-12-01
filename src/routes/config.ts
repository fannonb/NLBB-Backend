import { Router } from "express";
import { getPublicReleaseConfig } from "../config/features";
import { DEFAULT_PLAN_AMOUNT, getPlatformSettings } from "../services/subscriptionPgService";
import { asyncHandler } from "../utils/asyncHandler";

export const configRouter = Router();

configRouter.get(
  "/public",
  asyncHandler(async (_req, res) => {
    const settings = await getPlatformSettings();
    const config = getPublicReleaseConfig();
    res.json({
      success: true,
      data: {
        ...config,
        providerMonthlyPriceKes: DEFAULT_PLAN_AMOUNT,
        featureFlags: {
          ...config.featureFlags,
          subscriptionsPaused: settings.subscriptionsPaused,
        },
      },
    });
  })
);
