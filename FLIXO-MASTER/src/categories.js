export const SERVICE_CATEGORIES = Object.freeze([
  { id: "plumbing", label: "Plumbing" },
  { id: "electrical", label: "Electrical work" },
  { id: "appliance-repair", label: "Appliance repair" },
  { id: "home-renovation", label: "Home renovation and finishing" },
  { id: "phone-computer-repair", label: "Phone and computer repair" },
  { id: "furniture-assembly", label: "Furniture assembly and repair" },
  { id: "heating-cooling", label: "Heating and air-conditioning" },
  { id: "locksmith", label: "Locksmith and door repair" },
]);

export const CATEGORY_IDS = Object.freeze(SERVICE_CATEGORIES.map((category) => category.id));

// Phase 1 pilot area. Extra cities are enabled by configuration, not code changes.
export const PILOT_CITIES = Object.freeze([
  { id: "bishkek", label: "Bishkek" },
  { id: "kara-balta", label: "Kara-Balta" },
  { id: "tokmok", label: "Tokmok" },
]);

export const PILOT_CITY_IDS = Object.freeze(PILOT_CITIES.map((city) => city.id));

export const TIME_FLEXIBILITY = Object.freeze(["exact", "morning", "afternoon", "evening", "flexible"]);

export const CONTACT_TYPES = Object.freeze(["phone", "whatsapp", "email", "telegram"]);
