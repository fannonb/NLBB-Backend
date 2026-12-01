import type { Provider } from "../../types/domain";

export interface ProviderFilters {
  search?: string;
  category?: string;
  onlySubscribed?: boolean;
}

export interface AuthContext {
  uid: string;
  role: string;
}

export type ProviderListItem = Omit<Provider, "ownerUserId"> & { ownerUserId?: string; isSubscribed: boolean };

export interface ProviderCardFilters {
  search?: string;
  category?: string;
  minRating?: number;
  maxPrice?: number;
  openNow?: boolean;
  ids?: string[];
  cursor?: { name: string; id: string };
  limit: number;
}

export interface MarketplaceCategory {
  id: string;
  name: string;
  icon: string;
  slug?: string;
  sortOrder?: number;
  isActive?: boolean;
}

export interface MarketplaceRepository {
  listCategories(): Promise<MarketplaceCategory[]>;
  listProviders(filters: ProviderFilters, currentUser?: AuthContext): Promise<ProviderListItem[]>;
  getProviderById(id: string, currentUser?: AuthContext): Promise<ProviderListItem | null>;
}
