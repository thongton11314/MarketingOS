// What the app knows before it has met a business. Used by the Worker and the screens.

export type Role = "owner" | "manager" | "staff";
export type AgentId = "reviews" | "content" | "seo" | "leads" | "campaigns" | "reporting";
export type Level = "off" | "ask" | "easy";
export type TapType =
  | "call" | "book" | "order" | "directions" | "quote" | "menu" | "form" | "message" | "email" | "social" | "buy";

export const TAP_LABELS: Record<TapType, string> = {
  call: "Call",
  book: "Book",
  order: "Order",
  directions: "Directions",
  quote: "Get a quote",
  menu: "Menu",
  form: "Send a form",
  message: "Message",
  email: "Email",
  social: "Social links",
  buy: "Buy",
};

/** The taps that matter most come first, for each type of business. */
export const BUSINESS_TYPES = {
  salon: { label: "Salon or spa", taps: ["book", "call", "directions"], pages: "one page for each main treatment" },
  restaurant: { label: "Restaurant or cafe", taps: ["order", "directions", "menu", "call"], pages: "menu, catering and private events" },
  home: { label: "Plumber, electrician or home service", taps: ["call", "quote", "form"], pages: "one page for each job and town served" },
  shop: { label: "Shop", taps: ["buy", "directions", "call"], pages: "one page for each main product group" },
  health: { label: "Clinic, dentist or gym", taps: ["book", "call", "form"], pages: "one page for each treatment or class" },
  other: { label: "Something else", taps: ["call", "form", "directions"], pages: "one page for each main service" },
} as const satisfies Record<string, { label: string; taps: TapType[]; pages: string }>;
export type BusinessType = keyof typeof BUSINESS_TYPES;

export const AGENTS: Record<AgentId, { name: string; job: string; asks: string; easy: string | null }> = {
  reviews: {
    name: "Reviews",
    job: "Writes a reply to each new review.",
    asks: "Replies to 1 to 4-star reviews",
    easy: "Replies to 5-star reviews, when every fact checks out",
  },
  content: {
    name: "Content",
    job: "Writes one post a week and fits it to Google, Facebook and Instagram.",
    asks: "Every new post",
    easy: null,
  },
  seo: {
    name: "Website SEO",
    job: "Checks your website every week, watches your searches and competitors, and writes the pages you're missing.",
    asks: "Every new page and wording change",
    easy: null,
  },
  leads: {
    name: "Leads",
    job: "Drafts an answer to each message from your contact form.",
    asks: "Every reply",
    easy: null,
  },
  campaigns: {
    name: "Campaigns",
    job: "Writes a come-back email for customers who said yes to hearing from you.",
    asks: "Every email",
    easy: null,
  },
  reporting: {
    name: "Reporting",
    job: "Collects the numbers every day and suggests what to do next.",
    asks: "Nothing. It only reads and reports.",
    easy: null,
  },
};
export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

export const FACTS = [
  { key: "services", label: "Services and prices", hint: "One per line, such as: Gel manicure, $45", long: true },
  { key: "hours", label: "Hours", hint: "Monday to Saturday, 10 AM to 7 PM", long: true },
  { key: "phone", label: "Phone", hint: "(555) 010-0100", long: false },
  { key: "email", label: "Email for replies", hint: "Customers' answers go here", long: false },
  { key: "address", label: "Address", hint: "Needed on every customer email by law", long: false },
  { key: "area", label: "Towns you serve", hint: "Springfield, Chatham, Rochester", long: false },
  { key: "booking_url", label: "Booking or ordering link", hint: "https://", long: false },
  { key: "about", label: "What makes you different", hint: "Family owned, 20 years in town", long: true },
  { key: "offers", label: "Offers you allow", hint: "The agents never offer anything that isn't here", long: true },
  { key: "tone", label: "How you sound", hint: "Warm, short sentences, no slang", long: false },
  { key: "avoid", label: "Never say", hint: "Words or claims to stay away from", long: false },
] as const;
export type FactKey = (typeof FACTS)[number]["key"];

/** The editable parts of each kind of draft, in the order they are shown. */
export const DRAFT_FIELDS: Record<string, { key: string; label: string; long: boolean }[]> = {
  review_reply: [{ key: "reply", label: "Your reply", long: true }],
  social_post: [
    { key: "google", label: "Google", long: true },
    { key: "facebook", label: "Facebook", long: true },
    { key: "instagram", label: "Instagram", long: true },
    { key: "image_url", label: "Photo link (Instagram needs one)", long: false },
  ],
  page: [
    { key: "title", label: "Page title", long: false },
    { key: "meta_description", label: "Text shown in Google", long: true },
    { key: "body", label: "Page", long: true },
  ],
  page_fix: [
    { key: "page_title", label: "New page title", long: false },
    { key: "meta_description", label: "New text shown in Google", long: true },
  ],
  lead_reply: [
    { key: "subject", label: "Subject", long: false },
    { key: "message", label: "Message", long: true },
  ],
  campaign_email: [
    { key: "subject", label: "Subject", long: false },
    { key: "message", label: "Message", long: true },
  ],
};
export type DraftKind = "review_reply" | "social_post" | "page" | "page_fix" | "lead_reply" | "campaign_email";

export type Finding = { id: string; title: string; why: string; todo: string; weight: number };
export type SiteCheck = {
  url: string;
  host: string;
  pages: { path: string; title: string; description: string; h1: string; status: number }[];
  /** 0 to 100. The share of our checks that passed, with the ones that matter most counting more. */
  score: number;
  findings: Finding[];
  good: string[];
  facts: Partial<Record<FactKey, string>>;
  name: string;
  type: BusinessType;
};
