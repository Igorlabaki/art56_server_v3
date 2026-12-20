import { Contact, ContactType, PartnerCategory } from "@prisma/client";
import { CreateContactRequestParams } from "../../zod/contact/create-contact-params-schema";
import { UpdateContactRequestParams } from "../../zod/contact/update-contact-params-schema";
import type { TeamAccessStatus } from "../../use-cases/venue-access/team";

export type ContactDetails = Omit<Contact, "linkedUserId"> & { accessStatus?: TeamAccessStatus };

export interface ContactListDbQuery {
  venueId: string;
  name?: string;
  type?: ContactType;
  q?: string;
  category?: PartnerCategory;
  skip?: number;
  take?: number;
}

export interface ContactListSummary {
  total: number;
  withLogo: number;
  withDescription: number;
}

export interface ContactRepositoryInterface {
  delete: (params: string) => Promise<ContactDetails | null>;
  getById: (params: string) => Promise<ContactDetails | null>;
  update: (params: UpdateContactRequestParams) => Promise<ContactDetails | null>;
  create: (params: CreateContactRequestParams) => Promise<ContactDetails | null>;
  list: (params: ContactListDbQuery) => Promise<{ items: ContactDetails[]; total: number }>;
  summarize: (params: ContactListDbQuery) => Promise<ContactListSummary>;
}
