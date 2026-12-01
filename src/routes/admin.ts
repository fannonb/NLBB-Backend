import { Router } from "express";
import { z } from "zod";
import { requireAdminAccess, requireAdminSessionForWrites } from "../middleware/auth";
import { adminMfa } from "./adminMfa";
import { withDbTransaction } from "../db/client";
import {
  createAdminCategory,
  deleteAdminCategory,
  getAdminDashboardData,
  getAdminMarketplaceUserCounts,
  getAdminProviderListCounts,
  getAdminRevenueReport,
  listAdminCategories,
  listAdminProviders,
  listAdminUsers,
  softDeleteAdminUser,
  updateAdminUserStatus,
  updateAdminCategory,
  updateProviderAdminStatus,
  deleteAdminProvider,
} from "../services/adminPgService";
import {
  getSubscriptionSettings,
  pauseProviderSubscription,
  resumeProviderSubscription,
  setGlobalSubscriptionPause,
} from "../services/subscriptionPauseService";
import { CATEGORY_ICON_VALUES } from "../constants/categoryIcons";
import { asyncHandler } from "../utils/asyncHandler";

export const adminRouter = Router();

adminRouter.use(requireAdminAccess);
adminRouter.use("/mfa", adminMfa);
adminRouter.use(requireAdminSessionForWrites);

const categoryIconSchema = z.enum(CATEGORY_ICON_VALUES);
const categoryCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  icon: categoryIconSchema,
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  isActive: z.boolean().optional(),
});
const categoryUpdateSchema = categoryCreateSchema.partial().refine(
  (payload) => Object.keys(payload).length > 0,
  "At least one category field is required"
);
const pagination = {
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  counts: z.literal("true").optional(),
};
const pageResult = <T,>(rows: T[], limit?: number, counts?: Record<string, number>) =>
  limit === undefined ? rows : { items: rows.slice(0, limit), hasMore: rows.length > limit, counts };

adminRouter.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: await listAdminCategories() });
  })
);

adminRouter.post(
  "/categories",
  asyncHandler(async (req, res) => {
    const category = await withDbTransaction(() => createAdminCategory(categoryCreateSchema.parse(req.body), req.auth!.uid));
    res.status(201).json({ success: true, data: category });
  })
);

adminRouter.patch(
  "/categories/:categoryId",
  asyncHandler(async (req, res) => {
    const category = await withDbTransaction(() => updateAdminCategory(
      req.params.categoryId,
      categoryUpdateSchema.parse(req.body),
      req.auth!.uid
    ));
    if (!category) {
      return res.status(404).json({
        success: false,
        error: { code: "CATEGORY_NOT_FOUND", message: "Category not found" },
      });
    }
    res.json({ success: true, data: category });
  })
);

adminRouter.delete(
  "/categories/:categoryId",
  asyncHandler(async (req, res) => {
    const result = await withDbTransaction(() => deleteAdminCategory(req.params.categoryId, req.auth!.uid));
    if (!result) {
      return res.status(404).json({
        success: false,
        error: { code: "CATEGORY_NOT_FOUND", message: "Category not found" },
      });
    }
    res.json({ success: true, data: result });
  })
);

adminRouter.get(
  "/dashboard",
  asyncHandler(async (_req, res) => {
    const data = await getAdminDashboardData();
    res.json({ success: true, data });
  })
);

adminRouter.get(
  "/providers",
  asyncHandler(async (req, res) => {
    const query = z
      .object({
        status: z.string().optional(),
        q: z.string().max(200).optional(),
        ...pagination,
      })
      .parse(req.query);
    const providers = await listAdminProviders({
      status: query.status,
      query: query.q,
      limit: query.limit === undefined ? undefined : query.limit + 1,
      offset: query.offset,
    });
    const counts = query.counts ? await getAdminProviderListCounts() : undefined;
    res.json({ success: true, data: pageResult(providers, query.limit, counts) });
  })
);

adminRouter.patch(
  "/providers/:providerId/status",
  asyncHandler(async (req, res) => {
    const payload = z
      .object({ status: z.enum(["pending", "approved", "suspended"]) })
      .parse(req.body);
    const provider = await withDbTransaction(() => updateProviderAdminStatus(
      req.params.providerId,
      payload.status,
      req.auth!.uid
    ));
    if (!provider) {
      return res.status(404).json({
        success: false,
        error: {
          code: "PROVIDER_NOT_FOUND",
          message: "Provider not found",
        },
      });
    }
    res.json({ success: true, data: provider });
  })
);

adminRouter.patch(
  "/providers/:providerId/verify",
  asyncHandler(async (req, res) => {
    const payload = z.object({ isVerified: z.boolean() }).parse(req.body);
    const provider = await withDbTransaction(() => updateProviderAdminStatus(
      req.params.providerId,
      payload.isVerified ? "approved" : "pending",
      req.auth!.uid
    ));
    if (!provider) {
      return res.status(404).json({
        success: false,
        error: {
          code: "PROVIDER_NOT_FOUND",
          message: "Provider not found",
        },
      });
    }
    res.json({ success: true, data: provider });
  })
);

adminRouter.delete(
  "/providers/:providerId",
  asyncHandler(async (req, res) => {
    const result = await withDbTransaction(() => deleteAdminProvider(req.params.providerId, req.auth!.uid));
    if (!result) {
      return res.status(404).json({
        success: false,
        error: {
          code: "PROVIDER_NOT_FOUND",
          message: "Provider not found",
        },
      });
    }
    res.json({ success: true, data: result });
  })
);

adminRouter.get(
  "/users",
  asyncHandler(async (req, res) => {
    const query = z
      .object({
        status: z.string().optional(),
        q: z.string().max(200).optional(),
        role: z.enum(["all", "customer", "provider", "admin", "marketplace"]).optional(),
        ...pagination,
      })
      .parse(req.query);
    const users = await listAdminUsers({
      status: query.status,
      query: query.q,
      role: query.role,
      limit: query.limit === undefined ? undefined : query.limit + 1,
      offset: query.offset,
    });
    const counts = query.counts ? await getAdminMarketplaceUserCounts() : undefined;
    res.json({ success: true, data: pageResult(users, query.limit, counts) });
  })
);

adminRouter.patch(
  "/users/:userId/status",
  asyncHandler(async (req, res) => {
    const payload = z.object({ status: z.enum(["active", "disabled"]) }).parse(req.body);
    const user = await withDbTransaction(() => updateAdminUserStatus(req.params.userId, payload.status, req.auth!.uid));
    if (!user) {
      return res.status(404).json({
        success: false,
        error: { code: "USER_NOT_FOUND", message: "User not found" },
      });
    }
    res.json({ success: true, data: user });
  })
);

adminRouter.delete(
  "/users/:userId",
  asyncHandler(async (req, res) => {
    const result = await withDbTransaction(() => softDeleteAdminUser(req.params.userId, req.auth!.uid));
    if (!result) {
      return res.status(404).json({
        success: false,
        error: { code: "USER_NOT_FOUND", message: "User not found" },
      });
    }
    res.json({ success: true, data: result });
  })
);

adminRouter.get(
  "/revenue",
  asyncHandler(async (_req, res) => {
    const data = await getAdminRevenueReport();
    res.json({ success: true, data });
  })
);

adminRouter.get(
  "/settings",
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: await getSubscriptionSettings() });
  })
);

adminRouter.patch(
  "/settings/subscriptions",
  asyncHandler(async (req, res) => {
    const payload = z
      .object({
        paused: z.boolean(),
        reason: z.string().trim().max(500).optional(),
      })
      .parse(req.body);
    const data = await setGlobalSubscriptionPause(payload.paused, req.auth!.uid, payload.reason);
    res.json({ success: true, data });
  })
);

adminRouter.post(
  "/providers/:providerId/subscription/pause",
  asyncHandler(async (req, res) => {
    const payload = z
      .object({
        reason: z.string().trim().max(500).optional(),
      })
      .parse(req.body ?? {});
    const data = await pauseProviderSubscription(req.params.providerId, req.auth!.uid, payload.reason);
    res.json({ success: true, data });
  })
);

adminRouter.post(
  "/providers/:providerId/subscription/resume",
  asyncHandler(async (req, res) => {
    const data = await resumeProviderSubscription(req.params.providerId, req.auth!.uid);
    res.json({ success: true, data });
  })
);
