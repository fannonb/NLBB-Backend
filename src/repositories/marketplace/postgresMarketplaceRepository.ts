import { and, asc, desc, eq, gte, gt, inArray, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  categories,
  providerMedia,
  providers,
  providerServices,
  providerSubscriptions,
  providerWorkingHours,
} from "../../db/schema";
import type { Provider, WorkingHoursDay } from "../../types/domain";
import { getPlatformSettings } from "../../services/subscriptionPgService";
import { isEffectivelyActive } from "../../services/subscriptionAccess";
import {
  sanitizeProvider,
  toIsoString,
  weekdayLabels,
} from "./shared";
import type { AuthContext, MarketplaceCategory, MarketplaceRepository, ProviderCardFilters } from "./types";
import { canonicalCategorySlug } from "../../utils/categorySlug";
import { resolvePublicMediaUrl } from "../../utils/mediaUrl";

type ProviderBaseRow = {
  id: string;
  ownerUserId: string;
  name: string;
  serviceCategories: string | null;
  description: string | null;
  location: string | null;
  address: string | null;
  latitude: string | null;
  longitude: string | null;
  phone: string | null;
  whatsapp: string | null;
  instagram: string | null;
  facebook: string | null;
  mpesaPhone: string | null;
  priceFrom: string;
  ratingAvg: string;
  reviewCount: number;
  isVerified: boolean;
  isOpen: boolean;
  createdAt: Date;
  updatedAt: Date;
  categoryName: string | null;
  categorySlug: string | null;
  adminStatus: string;
};

const normalizeCategory = (value?: string | null) => value?.trim().toLowerCase();
const parseCategoryList = (value?: string | null) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

const mapWorkingHours = (
  rows: Array<{ weekday: number; isOpen: boolean; openTime: string | null; closeTime: string | null }>
) =>
  [...rows]
    .sort((a, b) => a.weekday - b.weekday)
    .map<WorkingHoursDay>((row) => ({
      day: weekdayLabels[row.weekday] ?? String(row.weekday),
      isOpen: row.isOpen,
      openTime: row.openTime ?? "",
      closeTime: row.closeTime ?? "",
    }));

const buildProviderRecord = (
  row: ProviderBaseRow,
  servicesByProvider: Map<string, Provider["services"]>,
  mediaByProvider: Map<string, Array<{ kind: string; url: string }>>,
  hoursByProvider: Map<string, WorkingHoursDay[]>,
  subscriptionByProvider: Map<
    string,
    {
      status: string;
      expiresAt?: string | null;
      renewalDate?: string | null;
      pausedAt?: string | null;
      remainingMsAtPause?: number | null;
    }
  >,
  currentUser?: { uid: string; role: string },
  globallyPaused = false
) => {
  const media = mediaByProvider.get(row.id) ?? [];
  const galleryImages = media.filter((item) => item.kind === "gallery").map((item) => item.url);
  const avatar = media.find((item) => item.kind === "avatar")?.url;
  const coverImage = media.find((item) => item.kind === "cover")?.url;
  const workingHours = hoursByProvider.get(row.id) ?? [];
  const openDays = workingHours.filter((item) => item.isOpen);
  const primaryHours = openDays[0];
  const subscription = subscriptionByProvider.get(row.id);
  const isSubscribed = isEffectivelyActive(
    {
      status: subscription?.status,
      expiresAt: subscription?.expiresAt,
      renewalAt: subscription?.renewalDate,
      pausedAt: subscription?.pausedAt,
      remainingMsAtPause: subscription?.remainingMsAtPause,
    },
    globallyPaused
  );

  const provider: Provider = {
    id: row.id,
    ownerUserId: row.ownerUserId,
    name: row.name,
    category: row.serviceCategories?.trim() || row.categoryName || row.categorySlug || "General",
    description: row.description ?? "",
    avatar,
    coverImage,
    images: galleryImages,
    rating: Number(row.ratingAvg ?? 0),
    reviewCount: row.reviewCount ?? 0,
    location: row.location ?? "",
    address: row.address ?? "",
    coordinates:
      row.latitude !== null && row.longitude !== null
        ? {
            lat: Number(row.latitude),
            lng: Number(row.longitude),
          }
        : undefined,
    phone: row.phone ?? undefined,
    whatsapp: row.whatsapp ?? row.phone ?? undefined,
    instagram: row.instagram ?? undefined,
    facebook: row.facebook ?? undefined,
    mpesaPhone: row.mpesaPhone ?? undefined,
    openTime: primaryHours?.openTime ?? "",
    closeTime: primaryHours?.closeTime ?? "",
    workDays: openDays.map((item) => item.day).join(", "),
    workingHours,
    priceFrom: Number(row.priceFrom ?? 0),
    isVerified: row.isVerified,
    isOpen: row.isOpen,
    services: servicesByProvider.get(row.id) ?? [],
    galleryImages,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };

  return sanitizeProvider(
    provider,
    !!currentUser,
    currentUser?.uid === provider.ownerUserId || currentUser?.role === "admin",
    isSubscribed
  );
};

const isOwnerOrAdmin = (providerOwnerUserId: string, currentUser?: { uid: string; role: string }) =>
  !!currentUser && (currentUser.uid === providerOwnerUserId || currentUser.role === "admin");

const fetchProvidersBase = async () => {
  const db = getDb();
  return db
    .select({
      id: providers.id,
      ownerUserId: providers.ownerUserId,
      name: providers.name,
      serviceCategories: providers.serviceCategories,
      description: providers.description,
      location: providers.location,
      address: providers.address,
      latitude: providers.latitude,
      longitude: providers.longitude,
      phone: providers.phone,
      whatsapp: providers.whatsapp,
      instagram: providers.instagram,
      facebook: providers.facebook,
      mpesaPhone: providers.mpesaPhone,
      priceFrom: providers.priceFrom,
      ratingAvg: providers.ratingAvg,
      reviewCount: providers.reviewCount,
      isVerified: providers.isVerified,
      isOpen: providers.isOpen,
      createdAt: providers.createdAt,
      updatedAt: providers.updatedAt,
      categoryName: categories.name,
      categorySlug: categories.slug,
      adminStatus: providers.adminStatus,
    })
    .from(providers)
    .leftJoin(categories, eq(providers.categoryId, categories.id))
    .where(ne(providers.adminStatus, "deleted"))
    .orderBy(asc(providers.name));
};

const fetchProviderDetails = async (providerIds: string[]) => {
  const db = getDb();

  if (providerIds.length === 0) {
    return {
      servicesByProvider: new Map<string, Provider["services"]>(),
      mediaByProvider: new Map<string, Array<{ kind: string; url: string }>>(),
      hoursByProvider: new Map<string, WorkingHoursDay[]>(),
      subscriptionByProvider: new Map<
        string,
        {
          status: string;
          expiresAt?: string | null;
          renewalDate?: string | null;
          pausedAt?: string | null;
          remainingMsAtPause?: number | null;
        }
      >(),
    };
  }

  const [serviceRows, mediaRows, hourRows, subscriptionRows] = await Promise.all([
    db
      .select({
        id: providerServices.id,
        providerId: providerServices.providerId,
        name: providerServices.name,
        description: providerServices.description,
        durationMinutes: providerServices.durationMinutes,
        priceAmount: providerServices.priceAmount,
        isActive: providerServices.isActive,
        sortOrder: providerServices.sortOrder,
      })
      .from(providerServices)
      .where(inArray(providerServices.providerId, providerIds))
      .orderBy(asc(providerServices.providerId), asc(providerServices.sortOrder), asc(providerServices.name)),
    db
      .select({
        providerId: providerMedia.providerId,
        kind: providerMedia.kind,
        publicUrl: providerMedia.publicUrl,
        storageKey: providerMedia.storageKey,
        sortOrder: providerMedia.sortOrder,
        createdAt: providerMedia.createdAt,
      })
      .from(providerMedia)
      .where(inArray(providerMedia.providerId, providerIds))
      .orderBy(asc(providerMedia.providerId), asc(providerMedia.sortOrder), asc(providerMedia.createdAt)),
    db
      .select({
        providerId: providerWorkingHours.providerId,
        weekday: providerWorkingHours.weekday,
        isOpen: providerWorkingHours.isOpen,
        openTime: providerWorkingHours.openTime,
        closeTime: providerWorkingHours.closeTime,
      })
      .from(providerWorkingHours)
      .where(inArray(providerWorkingHours.providerId, providerIds))
      .orderBy(asc(providerWorkingHours.providerId), asc(providerWorkingHours.weekday)),
    db
      .select({
        providerId: providerSubscriptions.providerId,
        status: providerSubscriptions.status,
        expiresAt: providerSubscriptions.expiresAt,
        renewalAt: providerSubscriptions.renewalAt,
        pausedAt: providerSubscriptions.pausedAt,
        remainingMsAtPause: providerSubscriptions.remainingMsAtPause,
        createdAt: providerSubscriptions.createdAt,
      })
      .from(providerSubscriptions)
      .where(inArray(providerSubscriptions.providerId, providerIds))
      .orderBy(desc(providerSubscriptions.createdAt)),
  ]);

  const servicesByProvider = new Map<string, Provider["services"]>();
  for (const row of serviceRows) {
    const list = servicesByProvider.get(row.providerId) ?? [];
    list.push({
      id: row.id,
      name: row.name,
      description: row.description ?? "",
      duration: row.durationMinutes,
      price: Number(row.priceAmount ?? 0),
      category: "General",
      isActive: row.isActive,
    });
    servicesByProvider.set(row.providerId, list);
  }

  const mediaByProvider = new Map<string, Array<{ kind: string; url: string }>>();
  for (const row of mediaRows) {
    const list = mediaByProvider.get(row.providerId) ?? [];
    list.push({
      kind: row.kind,
      url: resolvePublicMediaUrl(row.publicUrl, row.storageKey) ?? row.publicUrl ?? row.storageKey,
    });
    mediaByProvider.set(row.providerId, list);
  }

  const rawHours = new Map<
    string,
    Array<{ weekday: number; isOpen: boolean; openTime: string | null; closeTime: string | null }>
  >();
  for (const row of hourRows) {
    const list = rawHours.get(row.providerId) ?? [];
    list.push(row);
    rawHours.set(row.providerId, list);
  }

  const hoursByProvider = new Map<string, WorkingHoursDay[]>();
  for (const [providerId, rows] of rawHours.entries()) {
    hoursByProvider.set(providerId, mapWorkingHours(rows));
  }

  const subscriptionByProvider = new Map<
    string,
    {
      status: string;
      expiresAt?: string | null;
      renewalDate?: string | null;
      pausedAt?: string | null;
      remainingMsAtPause?: number | null;
    }
  >();
  for (const row of subscriptionRows) {
    if (!subscriptionByProvider.has(row.providerId)) {
      subscriptionByProvider.set(row.providerId, {
        status: row.status,
        expiresAt: row.expiresAt ? toIsoString(row.expiresAt) : null,
        renewalDate: row.renewalAt ? toIsoString(row.renewalAt) : null,
        pausedAt: row.pausedAt ? toIsoString(row.pausedAt) : null,
        remainingMsAtPause: row.remainingMsAtPause,
      });
    }
  }

  return { servicesByProvider, mediaByProvider, hoursByProvider, subscriptionByProvider };
};

export const listProviderCards = async (filters: ProviderCardFilters, viewer?: AuthContext) => {
  const db = getDb();
  const { subscriptionsPaused } = await getPlatformSettings();
  const subscription = db.select({
    status: providerSubscriptions.status,
    pausedAt: providerSubscriptions.pausedAt,
    expiresAt: providerSubscriptions.expiresAt,
    renewalAt: providerSubscriptions.renewalAt,
  }).from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, providers.id))
    .orderBy(desc(providerSubscriptions.createdAt), desc(providerSubscriptions.id))
    .limit(1).as("listing_subscription");

  const subscribed = subscriptionsPaused ? sql<boolean>`true` : sql<boolean>`coalesce((
    ${subscription.pausedAt} is not null or
    (${subscription.status} = 'active' and coalesce(${subscription.expiresAt}, ${subscription.renewalAt}) > now())
  ), false)`;

  const canManage = viewer?.role === "admin" ? sql`true` : viewer ? eq(providers.ownerUserId, viewer.uid) : sql`false`;
  const search = filters.search?.trim();
  const categoryKey = normalizeCategory(filters.category);
  const rows = await db.select({
    id: providers.id,
    name: providers.name,
    serviceCategories: providers.serviceCategories,
    categoryName: categories.name,
    categorySlug: categories.slug,
    location: providers.location,
    latitude: providers.latitude,
    longitude: providers.longitude,
    priceFrom: providers.priceFrom,
    rating: providers.ratingAvg,
    reviewCount: providers.reviewCount,
    isVerified: providers.isVerified,
    isOpen: providers.isOpen,
    isSubscribed: subscribed,
  }).from(providers)
    .leftJoin(categories, eq(categories.id, providers.categoryId))
    .leftJoinLateral(subscription, sql`true`)
    .where(and(
      ne(providers.adminStatus, "deleted"),
      or(canManage, and(eq(providers.adminStatus, "approved"), subscribed)),
      filters.ids ? inArray(providers.id, filters.ids) : undefined,
      search ? sql`position(lower(${search}) in lower(concat_ws(' ', ${providers.name}, ${categories.name}, ${providers.serviceCategories}, ${providers.location}, ${providers.address}))) > 0` : undefined,
      categoryKey ? sql`(lower(${categories.name}) = ${categoryKey} or lower(${categories.slug}) = ${categoryKey} or
        exists (select 1 from unnest(string_to_array(${providers.serviceCategories}, ',')) as service_category
          where lower(trim(service_category)) = ${categoryKey}))` : undefined,
      filters.minRating !== undefined ? gte(providers.ratingAvg, String(filters.minRating)) : undefined,
      filters.maxPrice !== undefined ? lte(providers.priceFrom, String(filters.maxPrice)) : undefined,
      filters.openNow ? eq(providers.isOpen, true) : undefined,
      filters.cursor ? or(gt(providers.name, filters.cursor.name), and(eq(providers.name, filters.cursor.name), gt(providers.id, filters.cursor.id))) : undefined,
    ))
    .orderBy(asc(providers.name), asc(providers.id))
    .limit(filters.limit + 1);

  const page = rows.slice(0, filters.limit);
  const media = page.length === 0 ? [] : await db.select({
    providerId: providerMedia.providerId,
    publicUrl: providerMedia.publicUrl,
    storageKey: providerMedia.storageKey,
  }).from(providerMedia).where(and(
    inArray(providerMedia.providerId, page.map((row) => row.id)),
    eq(providerMedia.kind, "cover"),
  )).orderBy(asc(providerMedia.sortOrder), asc(providerMedia.createdAt));
  const covers = new Map<string, string | undefined>();
  for (const image of media) {
    if (!covers.has(image.providerId)) covers.set(image.providerId, resolvePublicMediaUrl(image.publicUrl, image.storageKey));
  }
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.serviceCategories?.trim() || row.categoryName || row.categorySlug || "General",
      location: row.location ?? "",
      coverImage: covers.get(row.id),
      coordinates: row.latitude !== null && row.longitude !== null
        ? { lat: Number(row.latitude), lng: Number(row.longitude) } : undefined,
      priceFrom: Number(row.priceFrom ?? 0),
      rating: Number(row.rating ?? 0),
      reviewCount: row.reviewCount ?? 0,
      isOpen: row.isOpen,
      isVerified: row.isVerified,
      isSubscribed: row.isSubscribed,
    })),
    nextCursor: rows.length > filters.limit && last ? { name: last.name, id: last.id } : null,
  };
};

export const createPostgresMarketplaceRepository = (): MarketplaceRepository => ({
  async listCategories(): Promise<MarketplaceCategory[]> {
    const db = getDb();
    const rows = await db
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        icon: categories.icon,
        sortOrder: categories.sortOrder,
        isActive: categories.isActive,
      })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.sortOrder), asc(categories.name));

    const byCanonical = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const key = canonicalCategorySlug(row.slug);
      const existing = byCanonical.get(key);
      if (!existing) {
        byCanonical.set(key, row);
        continue;
      }
      const preferNew =
        row.slug === key && existing.slug !== key
          ? true
          : existing.slug === key && row.slug !== key
            ? false
            : row.sortOrder < existing.sortOrder ||
              (row.sortOrder === existing.sortOrder && row.name.localeCompare(existing.name) < 0);
      if (preferNew) {
        byCanonical.set(key, row);
      }
    }

    return [...byCanonical.values()].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
    );
  },

  async listProviders(filters, currentUser) {
    const rows = await fetchProvidersBase();
    const normalizedSearch = filters.search?.trim().toLowerCase();
    const normalizedCategory = normalizeCategory(filters.category);

    const filteredRows = rows.filter((row) => {
      const categoryValues = parseCategoryList(row.serviceCategories);
      const primaryCategoryValue = normalizeCategory(row.categoryName ?? row.categorySlug ?? "");
      const matchesCategory =
        !normalizedCategory ||
        categoryValues.includes(normalizedCategory) ||
        primaryCategoryValue === normalizedCategory;
      if (!matchesCategory) {
        return false;
      }

      if (
        normalizedSearch &&
        ![row.name, row.categoryName ?? "", row.location ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(normalizedSearch)
      ) {
        return false;
      }

      if (row.adminStatus !== "approved" && !isOwnerOrAdmin(row.ownerUserId, currentUser)) {
        return false;
      }

      return true;
    });

    const details = await fetchProviderDetails(filteredRows.map((row) => row.id));
    const settings = await getPlatformSettings();
    const providersList = filteredRows.map((row) =>
      buildProviderRecord(
        row,
        details.servicesByProvider,
        details.mediaByProvider,
        details.hoursByProvider,
        details.subscriptionByProvider,
        currentUser,
        settings.subscriptionsPaused
      )
    );

    return providersList.filter((provider, index) => provider.isSubscribed || isOwnerOrAdmin(filteredRows[index].ownerUserId, currentUser));
  },

  async getProviderById(id, currentUser) {
    const db = getDb();
    const rows = await db
      .select({
        id: providers.id,
        ownerUserId: providers.ownerUserId,
        name: providers.name,
        serviceCategories: providers.serviceCategories,
        description: providers.description,
        location: providers.location,
        address: providers.address,
        latitude: providers.latitude,
        longitude: providers.longitude,
        phone: providers.phone,
        whatsapp: providers.whatsapp,
        instagram: providers.instagram,
        facebook: providers.facebook,
        mpesaPhone: providers.mpesaPhone,
        priceFrom: providers.priceFrom,
        ratingAvg: providers.ratingAvg,
        reviewCount: providers.reviewCount,
        isVerified: providers.isVerified,
        isOpen: providers.isOpen,
        createdAt: providers.createdAt,
        updatedAt: providers.updatedAt,
        categoryName: categories.name,
        categorySlug: categories.slug,
        adminStatus: providers.adminStatus,
      })
      .from(providers)
      .leftJoin(categories, eq(providers.categoryId, categories.id))
      .where(and(eq(providers.id, id), ne(providers.adminStatus, "deleted")))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    const details = await fetchProviderDetails([id]);
    const settings = await getPlatformSettings();
    const provider = buildProviderRecord(
      row,
      details.servicesByProvider,
      details.mediaByProvider,
      details.hoursByProvider,
      details.subscriptionByProvider,
      currentUser,
      settings.subscriptionsPaused
    );

    if (
      row.adminStatus !== "approved" &&
      !isOwnerOrAdmin(row.ownerUserId, currentUser)
    ) {
      return null;
    }

    if (
      !provider.isSubscribed &&
      !isOwnerOrAdmin(row.ownerUserId, currentUser)
    ) {
      return null;
    }

    return provider;
  },
});
