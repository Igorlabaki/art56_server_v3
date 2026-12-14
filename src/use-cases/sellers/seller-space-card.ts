export const sellerSpaceVenueSelect = {
    id: true,
    name: true,
    logoUrl: true,
    slogan: true,
    proposalPrimaryColor: true,
    proposalSecondaryColor: true,
    proposalTextColor: true,
} as const;

export function toSellerSpaceItem(venue: {
    id: string;
    name: string;
    logoUrl: string | null;
    slogan: string | null;
    proposalPrimaryColor: string | null;
    proposalSecondaryColor: string | null;
    proposalTextColor: string | null;
}) {
    return {
        venueId: venue.id,
        name: venue.name,
        logoUrl: venue.logoUrl,
        slogan: venue.slogan,
        proposalPrimaryColor: venue.proposalPrimaryColor,
        proposalSecondaryColor: venue.proposalSecondaryColor,
        proposalTextColor: venue.proposalTextColor,
    };
}
