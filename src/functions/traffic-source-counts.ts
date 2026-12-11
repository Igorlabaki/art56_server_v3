const BUCKET = {
    GOOGLE: "google",
    INSTAGRAM: "instagram",
    TIKTOK: "tikTok",
    FACEBOOK: "facebook",
    FRIEND: "friend",
    OTHER: "other",
    AIRBNB: "airbnb",
    SELLER: "seller",
    CHATGPT: "chatgpt",
} as const;

export type TrafficBucket = (typeof BUCKET)[keyof typeof BUCKET];

export interface TrafficSourceCounts {
    all: number;
    google: number;
    instagram: number;
    tikTok: number;
    facebook: number;
    friend: number;
    other: number;
    airbnb: number;
    seller: number;
    chatgpt: number;
}

export function trafficSourceCounts(rows: { trafficSource: string; count: number }[]): TrafficSourceCounts {
    const data: TrafficSourceCounts = {
        all: 0,
        google: 0,
        instagram: 0,
        tikTok: 0,
        facebook: 0,
        friend: 0,
        other: 0,
        airbnb: 0,
        seller: 0,
        chatgpt: 0,
    };
    for (const row of rows) {
        data.all += row.count;
        const bucket = BUCKET[row.trafficSource as keyof typeof BUCKET];
        if (bucket) data[bucket] += row.count;
    }
    return data;
}
