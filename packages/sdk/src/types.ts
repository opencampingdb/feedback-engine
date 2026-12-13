import type { HeldReason } from "./client.js";

/**
 * Payload types for the Open Camping DB feedback submission
 * (`POST /v1/feedback`), matching SPEC.md "Feedback submission".
 */

export type FeedbackType =
  | "report"
  | "review"
  | "check"
  | "review_report"
  | "photo"
  | "photo_report"
  | "photo_erasure"
  | "photo_removal"
  | "photo_vote"
  | "photo_hero"
  | "review_erasure"
  | "withdraw";
export type OwnerType = "owner_claim" | "owner_listing" | "owner_update";

export type ReportKind =
  | "closed"
  | "reopened"
  | "fact"
  | "wrong_location"
  | "new_place"
  | "other"
  /** A better name. `value` is the name. A person checks it. */
  | "name"
  /** A short description. `value` is the text. A person checks it. */
  | "description"
  /** What the place is. `place_kind` is the kind code. A person checks it. */
  | "kind"
  /** A new place should come down. `reason` says why. */
  | "remove"
  /**
   * A contact on a place is wrong or spam. `fact` names the contact and
   * `reason` says which. One report goes to a person. Reports from two
   * different sources within 90 days, at least one attested, take it down.
   */
  | "contact"
  /**
   * One fact on a place is wrong, and the traveller does not know the right
   * value. `fact` names it (a `DoubtFactName`) and there is no value; the
   * note is kept for reviewers and never published. One doubt goes to a
   * person. Doubts from two different sources within 90 days, at least one
   * attested, take the fact down until two new sources confirm it or someone
   * reports a new value. Facts from OSM or the owner stay up.
   */
  | "doubt"
  /**
   * Takes a value off a place: `fact` names any reportable fact, and there is
   * no value. It goes live as a correction would when the install that set
   * the place's current value sends it, with attestation. Any other clear is
   * held for a person (`not_own_value`). Values from OSM or the owner are
   * never cleared this way. To say someone else's value is wrong, send a
   * `doubt` or a `contact` report.
   */
  | "clear"
  /**
   * A Wikimedia Commons photo shown for a place is not of it. `file` names
   * the photo as the place's line in `commons.ndjson.gz` does. The app hides
   * the photo for the traveller who sent it at once, and the intake answers
   * `held` (`commons_report`): a reviewer gets the case. Reports from two
   * different sources within 90 days, at least one attested, add the place
   * and file to the data's do-not-match list, so the photo is never matched
   * to the place again.
   */
  | "commons_mismatch";

/** Why a contact on a place is reported: `wrong` (it reaches someone else, or nobody) or `spam`. */
export type ContactReportReason = "wrong" | "spam";

/** Why a new place should come down. */
export type NewPlaceReportReason = "not_there" | "fake" | "offensive" | "private_land" | "duplicate";

/**
 * A place kind code from `data/schema/kinds.json` in the data repository (the
 * OTWD site types plus the Open Camping DB extensions). The list lives there,
 * not here, so this package does not need a release when it changes.
 */
export type PlaceKind = string;

/** A kind's group, also from `data/schema/kinds.json`. */
export type PlaceGroup = string;

/**
 * Where a value in a place record came from, as its `fact_sources` entry
 * names it:
 * - `osm`: OpenStreetMap, through the data's nightly sync.
 * - `feedback`: a traveller's report.
 * - `contributed`: sent with a place a traveller added.
 * - `owner`: the place's verified owner.
 * - `community_report`: a community report.
 * - `rule`: a data rule in the release, named in the record's `fact_rules`.
 * - `overture`: Overture Maps, filling a gap no other source fills. Any other
 *   source replaces it, and it never goes to OpenStreetMap.
 * - `gnaf`: an address the release completes from G-NAF and Geoscape's
 *   suburb boundaries where the place has none. It has no `fact_dates`
 *   entry, and it never goes to OpenStreetMap.
 */
export const FACT_SOURCES = ["osm", "feedback", "contributed", "owner", "community_report", "rule", "overture", "gnaf"] as const;
export type FactSource = (typeof FACT_SOURCES)[number];

/** True for a source a place record's `fact_sources` may name. */
export const isFactSource = (value: unknown): value is FactSource => typeof value === "string" && (FACT_SOURCES as readonly string[]).includes(value);

export type PetsValue = "yes" | "no" | "leashed" | "seasonal";
/** true when there is a charge, false when free, donation when payment is by donation. */
export type FeeValue = boolean | "donation";
/** offroad: only off-road caravans get in. */
export type CaravansValue = boolean | "offroad";
/** The park chain or club a place belongs to. */
export type BrandValue =
  | "aspen"
  | "big4"
  | "discovery"
  | "family_parks"
  | "gday"
  | "ingenia"
  | "kui"
  | "nrma"
  | "reflections"
  | "tawk"
  | "yha"
  | "acc";
export type AccessValue = "2wd" | "awd" | "4wd" | "unknown";
/**
 * Who may use a place by the vehicle they drive. `heavy_vehicles_only`: only
 * heavy vehicles (trucks), and others may be fined for stopping there. More
 * values may be added later, such as cars only.
 */
export type VehicleAccessValue = "heavy_vehicles_only";
export type EntryValue = "public" | "customers" | "permit" | "private";
export type WaterType = "tank_fill" | "fountain";
/** How the toilets work (OSM toilets:disposal). `dry` is composting or bucket. */
export type ToiletType = "flush" | "pit" | "chemical" | "dry";
/** A fuel sold at the pump (OSM fuel:*=yes). `lpg` is LPG at the pump. */
export type FuelType = "diesel" | "unleaded_91" | "e10" | "unleaded_95" | "unleaded_98" | "e85" | "adblue" | "lpg";
/**
 * A nearby OSM object, worked out from the extract at each release: the
 * distance in metres to its nearest point (0 inside it, at most 5000, rounded
 * to 10 m) and its name when it has one.
 */
export interface NearbyFeature {
  distance_m: number;
  name?: string;
}
/** An Australian state or territory, as its abbreviation. */
export type AddressState = "NSW" | "VIC" | "QLD" | "SA" | "WA" | "TAS" | "NT" | "ACT";

/**
 * A place's street address, as `schema/place.schema.json` in the data
 * repository has it (OSM addr:*). It has a `street` or, for a rural address,
 * a named `place` instead. A released address (data format 13.6) may hold
 * only `suburb`, `state` and `postcode`, for a place with no street address
 * of its own. Each text field is 1 to 100 characters.
 */
export interface PlaceAddress {
  unit?: string;
  housenumber?: string;
  street?: string;
  /** A named rural place used instead of a street (OSM addr:place). */
  place?: string;
  suburb?: string;
  state?: AddressState;
  /** Four digits. */
  postcode?: string;
}

/** Facts a place record can hold, with the value type of each. */
export interface PlaceFacts {
  fee?: FeeValue;
  power?: boolean;
  pets?: PetsValue;
  /**
   * The months dogs are allowed, when `pets` is `seasonal`: one OSM month
   * range such as `May-Sep`, which may wrap the year end (`Dec-Feb`). It is
   * OSM's `dog:conditional=yes @ (May-Sep)`. `monthsInRange` reads it.
   */
  pets_months?: string;
  tents?: boolean;
  caravans?: CaravansValue;
  toilets?: boolean;
  /** How the toilets work. */
  toilet_type?: ToiletType;
  showers?: boolean;
  /** Hot water in the showers or basins. */
  hot_water?: boolean;
  drinking_water?: boolean;
  dump_station?: boolean;
  max_stay?: string;
  opening_hours?: string;
  website?: string;
  phone?: string;
  /** Road access. */
  access?: AccessValue;
  /** Who may stay (OSM access=*). */
  entry?: EntryValue;
  /** Who may use the place by vehicle, from OSM's hgv and access tags or a traveller. */
  vehicle_access?: VehicleAccessValue;
  /** drinking_water_point only. */
  water_type?: WaterType;
  /** Where to book. https only. */
  booking_url?: string;
  /** Bookings are needed before arriving. */
  booking_required?: boolean;
  // Who can get in.
  wheelchair?: boolean;
  generators?: boolean;
  motorhomes?: boolean;
  camper_trailers?: boolean;
  motorbikes?: boolean;
  /** Big rigs and buses 10 m and longer can get in and turn around. */
  big_rigs?: boolean;
  // What is there.
  non_drinking_water?: boolean;
  laundry?: boolean;
  kitchen?: boolean;
  bbq?: boolean;
  drive_through?: boolean;
  ensuite_sites?: boolean;
  bins?: boolean;
  picnic_tables?: boolean;
  campfires?: boolean;
  cabins?: boolean;
  pub?: boolean;
  // What to do.
  swimming?: boolean;
  fishing?: boolean;
  walking_tracks?: boolean;
  scenery?: boolean;
  wildlife?: boolean;
  playground?: boolean;
  games_room?: boolean;
  shade?: boolean;
  cycling_tracks?: boolean;
  offroad_tracks?: boolean;
  boat_ramp_nearby?: boolean;
  near_road?: boolean;
  // Services.
  telstra_signal?: boolean;
  mobile_signal?: boolean;
  wifi?: boolean;
  tv_reception?: boolean;
  pet_sitting?: boolean;
  fuel?: boolean;
  /** The fuels sold, in the order of `FuelType`. Read only: no report names it. */
  fuels?: FuelType[];
  /** Air for tyres. */
  air?: boolean;
  lpg?: boolean;
  car_wash?: boolean;
  vehicle_storage?: boolean;
  // Warnings.
  self_contained_only?: boolean;
  crocodiles?: boolean;
  sharks?: boolean;
  /** Box jellyfish, Irukandji or other dangerous jellyfish, at least in season. */
  marine_stingers?: boolean;
  /**
   * @deprecated Retired: open months in `opening_hours` replace it
   * (`openMonths`, `withOpenMonths`). Released values still read, but a fact
   * report, a doubt or owner facts naming it are refused (`RETIRED_FACTS`).
   */
  seasonal_closure?: boolean;
  dangerous_when_wet?: boolean;
  over_50s?: boolean;
  nudist?: boolean;
  // Charges, in OSM's charge syntax (`parseCharge`, `chargeConditions`).
  /** What a standard site costs, as the place publishes it: OSM `charge`, such as `57 AUD/night`. Values from OSM are kept as OSM has them. */
  charge?: string;
  /** Exceptions to `charge`, such as seasons: OSM `charge:conditional`, such as `75 AUD/night @ (Dec-Jan)`. */
  charge_conditional?: string;
  /** What a powered site costs, in the same syntax as `charge`. An extension: OSM has no tag for it yet. */
  charge_powered?: string;
  // Brand and contacts.
  brand?: BrandValue;
  /** Who runs the place: a council, a parks agency, a company. 1 to 200 characters. */
  operator?: string;
  /** A person checks it, as they check phones and links. */
  address?: PlaceAddress;
  email?: string;
  phone_2?: string;
  /** https only. */
  facebook?: string;
  /** https only. */
  instagram?: string;
  /** https only. */
  tiktok?: string;
  /** https only. */
  x?: string;
  // Nearby facts, worked out from OSM at each release. No report names them.
  /** The nearest beach within 5 km. */
  nearest_beach?: NearbyFeature;
  /** The nearest boat ramp within 5 km, other than the place itself. */
  nearest_boat_ramp?: NearbyFeature;
}

export type FactName = keyof PlaceFacts;
/** Facts worked out from OSM objects near a place at each release. No report or owner sets them. */
export type NearbyFactName = Extract<FactName, "nearest_beach" | "nearest_boat_ramp">;
/**
 * Facts an app report may name. booking_url comes only from owners, the
 * nearby facts only from OSM, and fuels only from OSM for now.
 */
export type ReportFactName = Exclude<FactName, "booking_url" | "fuels" | NearbyFactName>;
/** The contact facts and the address: checked with `contactProblem`, and what a `contact` report may name. */
export type ContactFactName = Extract<FactName, "website" | "phone" | "phone_2" | "email" | "facebook" | "instagram" | "tiktok" | "x" | "address">;
/** Facts a `doubt` report may name: any reportable fact except the contact facts and the address, which use the `contact` kind. */
export type DoubtFactName = Exclude<ReportFactName, ContactFactName>;
export type FactValue = boolean | string | PlaceAddress;

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * How a traveller knows what a first-hand report says. `seen_nearby`: the app
 * saw the device within its set distance of the place in the last 30 days.
 * `says_so`: with location off, the traveller answered yes to "Are you at
 * this place now, or were you here in the last month?". Never a location.
 */
export type FirstHand = "seen_nearby" | "says_so";

export interface ReportBody {
  kind: ReportKind;
  /**
   * Required when `kind` is `fact`. Required on `contact` too, where it is one
   * of the contact facts (`ContactFactName`), on `doubt`, where it is any
   * other fact (`DoubtFactName`), and on `clear`, where it is any fact.
   */
  fact?: ReportFactName;
  /** Required when `kind` is `fact`, `name` (the name) or `description` (the text). */
  value?: FactValue;
  /** Free text, up to 2,000 characters. */
  note?: string;
  /**
   * On `new_place` only: the place's name, 1 to 300 characters, checked as a
   * `name` report's value is and with the text checks. The note keeps the
   * traveller's other words.
   */
  name?: string;
  /**
   * On `new_place`: the kind the user picked, a code from
   * `data/schema/kinds.json`. Apply falls back to `campground` for a code the
   * data does not know. Required on `kind`: the kind the place should be.
   */
  place_kind?: string;
  /** Required on `remove` (a `NewPlaceReportReason`) and `contact` (a `ContactReportReason`), and allowed only there. */
  reason?: NewPlaceReportReason | ContactReportReason;
  /**
   * On `new_place` only: how to reach the place, each checked as a fact
   * report of that name is. Each is published with the place when it passes
   * `contactProblem`, and a person checks it otherwise.
   */
  contacts?: NewPlaceContacts;
  /**
   * On `new_place` only: the place's address, checked as an `address` fact
   * report's value is. It is published with the place when it passes
   * `contactProblem`, and a person checks it otherwise.
   */
  address?: PlaceAddress;
  /**
   * On `new_place` only: a short description, 1 to 500 characters, checked
   * as a `description` report's value is, then trimmed. It is published with
   * the place when it passes the text checks, and a person checks it otherwise.
   */
  description?: string;
  /** On `new_place` only: whether there is a charge, checked as a `fee` fact report's value is. Published with the place. */
  fee?: FeeValue;
  /** Required on `commons_mismatch`, and allowed only there: the Commons file name, as `file` in `commons.ndjson.gz`, 1 to 255 characters on one line. */
  file?: string;
  /**
   * On `fact`, `doubt`, `name`, `closed`, `reopened`, `kind`,
   * `wrong_location` and `remove` only (`FIRST_HAND_KINDS`), what a person at the place
   * sees: the report is a first-hand report, and how the app knows
   * (`FirstHand`). Leave it out otherwise. The location itself is never sent.
   */
  first_hand?: FirstHand;
  /**
   * On `fact` only: a page that shows the reported value, an https address of
   * up to 500 characters (`MAX_SOURCE_LENGTH`). It must be on a `.gov.au` host
   * or on the host of the place's own website on record (`sourceLinkProblem`);
   * the intake refuses any other host (`400 source_not_allowed`). The apply run
   * fetches the page, and a value the page shows counts as a second source.
   *
   * On `closed` and `remove`: a page that shows the place closed or is gone,
   * for example the new operator's page for the site. Any public https host,
   * up to 500 characters (`evidenceLinkProblem`). The intake looks it up in
   * URLhaus and holds the report for a person when it is listed or cannot be
   * checked. Whoever decides the report sees the link. It never counts as a
   * source on its own.
   */
  source?: string;
}

/** The contact facts a new place may carry. */
export type NewPlaceContacts = Partial<Pick<PlaceFacts, "phone" | "website" | "email">>;

export interface ReviewBody {
  stars: 1 | 2 | 3 | 4 | 5;
  /** Up to 2,000 characters. May be empty. */
  text: string;
  /** Month of the visit, `YYYY-MM`. */
  visited: string;
  /**
   * The app saw the phone within its set distance of the place in the 60 days
   * before the review. Only `true` is sent; leave it out otherwise. The
   * location itself is never sent.
   */
  visited_nearby?: true;
}

/** Why a traveller reports a published review. */
export type ReviewReportReason = "spam_ad" | "offensive" | "off_topic" | "fake" | "personal_details";

export interface ReviewReportBody {
  /** Id of the published review, `rev_<ulid>`. */
  review: string;
  reason: ReviewReportReason;
}

/**
 * Why a traveller reports a published photo. `illegal` is for child sexual
 * abuse material, an intimate image shared without consent, or terrorist or
 * violent extremist material: the photo stops being served at once and a
 * person decides.
 */
export type PhotoReportReason = "spam_ad" | "offensive" | "off_topic" | "not_this_place" | "personal_details" | "copyright" | "illegal";

export interface PhotoReportBody {
  /** Id of the published photo, `pho_<ulid>`. */
  photo: string;
  reason: PhotoReportReason;
}

export interface PhotoRemovalBody {
  /** Id of the contributor's own photo, `pho_<ulid>`. */
  photo: string;
}

/** A traveller's vote on a photo. `none` takes back an earlier vote and counts nothing. */
export type PhotoVoteValue = "helpful" | "not_helpful" | "none";

/**
 * A traveller's vote on a published traveller photo (`photo`) or on a
 * Wikimedia Commons file matched to the place (`commons`), never both. Each
 * source has one vote per photo, and the latest one counts.
 *
 * An older SDK sends `{ photo, helpful: true | false }`. The intake still
 * accepts it and reads true as `helpful` and false as `none`. The intake
 * stores `helpful` beside `vote` as well, true only for `helpful`, for apply
 * runs older than 0.41.0.
 */
export type PhotoVoteBody =
  | {
      /** Id of the published photo, `pho_<ulid>`. Never the traveller's own. */
      photo: string;
      commons?: never;
      vote: PhotoVoteValue;
    }
  | {
      /** The Commons file name without `File:`, as the release's `commons.ndjson.gz` names it. */
      commons: string;
      photo?: never;
      vote: PhotoVoteValue;
    };

/**
 * The files of a photo upload, as the meta part of `POST /v1/photos` names
 * them. The intake checks the bytes it receives against these.
 */
export interface PhotoFiles {
  /** SHA-256 (lower case hex) of the full size JPEG. */
  full_sha256: string;
  /** Size of the full size JPEG in bytes, at most 1.5 MB. */
  full_bytes: number;
  /** SHA-256 (lower case hex) of the thumbnail JPEG. */
  thumb_sha256: string;
  /** Size of the thumbnail in bytes, at most 200 KB. */
  thumb_bytes: number;
  /** The photo's point of interest, when the sending app worked one out. */
  focus?: PhotoFocus;
  /**
   * A short caption from the traveller, at most `MAX_PHOTO_CAPTION_LENGTH`
   * characters on one line. The apply run tidies it and runs the text checks a
   * review gets: a caption that fails them is left out and the photo goes on.
   */
  caption?: string;
  /**
   * The month the photo was taken, `YYYY-MM`, read from its Exif before the
   * metadata was removed (`photoTakenMonth`). Never in the future.
   */
  taken?: string;
}

/**
 * A photo's point of interest, so an app that shows the photo cropped can keep
 * it in view. Each value is 0 to 1 from the top left of the full size photo,
 * at most 3 decimal places.
 */
export interface PhotoFocus {
  x: number;
  y: number;
}

/** A stored photo upload: the files as the intake checked them. */
export interface StoredPhotoFiles extends PhotoFiles {
  /** Pixel size of the full size JPEG, read from the file. */
  width: number;
  height: number;
  /**
   * Google Cloud Vision SafeSearch's ratings of the full size file, when the
   * intake checks photos. `"unchecked"` when the check failed, so a person looks.
   */
  safesearch?: SafeSearchRatings | "unchecked";
}

/** How likely Google Cloud Vision SafeSearch rates each kind of content. */
export type Likelihood = "UNKNOWN" | "VERY_UNLIKELY" | "UNLIKELY" | "POSSIBLE" | "LIKELY" | "VERY_LIKELY";

export interface SafeSearchRatings {
  adult: Likelihood;
  violence: Likelihood;
  racy: Likelihood;
  medical: Likelihood;
  spoof: Likelihood;
}

export interface CheckBody {
  /** Day of the visit, `YYYY-MM-DD`. */
  visited: string;
  still_there: boolean;
  /**
   * The app saw the phone near the place at the time. Only `true` is sent;
   * leave it out otherwise. The location itself is never sent.
   */
  nearby?: true;
}

interface SubmissionBase {
  /** Place id (`ocdb_<ulid>`), or null for a new place. */
  place: string | null;
  /** Required for a new place. Allowed only on `new_place` and `wrong_location` reports. */
  location?: LatLon;
  /** Random per-install UUID. The intake hashes it before storage. */
  device: string;
  /**
   * Opaque id of the traveller's account: a keyed hash made by the app, never
   * a name or email. 16 to 128 characters of `A-Z a-z 0-9 _ -`. Reviews,
   * review reports and erasures need it unless the app key proves the install
   * with App Attest. The intake hashes it again (`ctr_` and 16 hex) before storage.
   */
  contributor?: string;
  app_version: string;
  /** The user accepted the ODbL/DbCL contribution terms. */
  consent: true;
}

export interface ReportSubmission extends SubmissionBase {
  type: "report";
  report: ReportBody;
}

export interface ReviewSubmission extends SubmissionBase {
  type: "review";
  place: string;
  review: ReviewBody;
  /**
   * A proof from the app's server (`signContributorProof` with action
   * `review` and photo `"*"`). Optional: a review without one is taken as
   * before. With a valid one the stored item is marked `proved`, so a review
   * that replaces the contributor's earlier review applies without waiting
   * for a person. Never stored.
   */
  contributor_proof?: string;
}

export interface CheckSubmission extends SubmissionBase {
  type: "check";
  place: string;
  check: CheckBody;
}

/** A traveller's report of a published review. `place` is the review's place. */
export interface ReviewReportSubmission extends SubmissionBase {
  type: "review_report";
  place: string;
  review_report: ReviewReportBody;
}

/**
 * The meta part of a photo upload (`POST /v1/photos`). The JPEG files travel
 * beside it in the same request. Needs a contributor.
 */
export interface PhotoSubmission extends SubmissionBase {
  type: "photo";
  place: string;
  photo: PhotoFiles;
}

/** A traveller's report of a published photo. `place` is the photo's place. */
export interface PhotoReportSubmission extends SubmissionBase {
  type: "photo_report";
  place: string;
  photo_report: PhotoReportBody;
}

/**
 * Marks a published photo helpful, or takes that back. `place` is the photo's
 * place. Needs a contributor.
 */
export interface PhotoVoteSubmission extends SubmissionBase {
  type: "photo_vote";
  place: string;
  photo_vote: PhotoVoteBody;
}

/** A place's hero photo, as its verified owner chooses it: a traveller photo, a Commons file, or none to clear the choice. */
export type PhotoHeroBody =
  | {
      /** Id of a published photo of the place, `pho_<ulid>`. */
      photo: string;
    }
  | {
      /** A Commons file matched to the place, its name without `File:`. */
      commons: string;
    }
  | {
      /** Clears the owner's choice. */
      none: true;
    };

/**
 * A place's verified owner choosing its hero photo, with the token from their
 * approved claim. The photo intake checks the token with the Open Camping DB
 * intake's owner check before it stores anything, and stores only that it
 * checked.
 */
export interface PhotoHeroSubmission extends SubmissionBase {
  type: "photo_hero";
  place: string;
  /** The token returned with the approved owner claim. Never stored. */
  token: string;
  photo_hero: PhotoHeroBody;
}

/**
 * Asks for every photo from the contributor to be removed, before their
 * account is deleted. `place` is null. Needs a contributor.
 */
export interface PhotoErasureSubmission extends SubmissionBase {
  type: "photo_erasure";
  place: null;
  /** A proof from the app's server (`signContributorProof`), needed when the app key has `contributor_proof_key`. Never stored. */
  contributor_proof?: string;
}

/**
 * Asks for every review from the contributor to be removed from the data, for
 * example when they delete their account or their data in the app. `place` is
 * null. Needs a contributor.
 */
export interface ReviewErasureSubmission extends SubmissionBase {
  type: "review_erasure";
  place: null;
  /** A proof from the app's server (`signContributorProof`), needed when the app key has `contributor_proof_key`. Never stored. */
  contributor_proof?: string;
}

/**
 * Asks for one of the contributor's own photos to be removed. `place` is the
 * photo's place. Needs a contributor, the one who sent the photo.
 */
export interface PhotoRemovalSubmission extends SubmissionBase {
  type: "photo_removal";
  place: string;
  photo_removal: PhotoRemovalBody;
  /** A proof from the app's server (`signContributorProof`), needed when the app key has `contributor_proof_key`. Never stored. */
  contributor_proof?: string;
}

/**
 * Takes back a new place the same install sent. `place` is the new place's id
 * (`newPlaceId`). Within 24 hours of the report the place is withdrawn. After
 * that it counts as one more report.
 */
export interface WithdrawSubmission extends SubmissionBase {
  type: "withdraw";
  place: string;
}

/** Contact details of an owner. They stay in the private inbox and are never published. */
export interface OwnerContact {
  name: string;
  email: string;
}

/** Facts a verified owner may set directly: every fact except road access and water_type. */
export type OwnerFactName = Exclude<FactName, "access" | "water_type" | "fuels" | NearbyFactName>;

export type OwnerFacts = Pick<PlaceFacts, OwnerFactName>;

interface OwnerBase {
  device: string;
  app_version: string;
  /** The owner accepted the owner terms. */
  terms_accepted: true;
}

/** "I run this place": a claim on a place already in the data. */
export interface OwnerClaimSubmission extends OwnerBase {
  type: "owner_claim";
  place: string;
  owner: OwnerContact;
  claim: {
    /** https page on the owner's own website or Facebook page where they will show the code. */
    proof_url: string;
  };
}

/** A private property (farm stay) that is not in the data yet. */
export interface OwnerListingSubmission extends OwnerBase {
  type: "owner_listing";
  place: null;
  location: LatLon;
  owner: OwnerContact;
  claim: { proof_url: string };
  listing: {
    name: string;
    /** Plain text, up to 500 characters. */
    description?: string;
    /** Must include `booking_url` or `phone`. */
    facts: OwnerFacts;
  };
}

/** A change from a verified owner, carrying the token from the claim. */
export interface OwnerUpdateSubmission extends OwnerBase {
  type: "owner_update";
  place: string;
  /** The token returned with the approved claim. The intake stores only its SHA-256. */
  token: string;
  update: OwnerUpdate;
}

export interface OwnerUpdate {
  facts?: OwnerFacts;
  /** Plain text, up to 500 characters. An empty string removes it. */
  description?: string;
  /** `temporarily_closed` needs `reopens`. `open` ends a temporary closure early. */
  status?: "open" | "temporarily_closed";
  /** Day the place reopens, `YYYY-MM-DD`. */
  reopens?: string;
  /** A new name goes to a person. */
  name?: string;
  /** A new location goes to a person. */
  location?: LatLon;
}

export type OwnerSubmission = OwnerClaimSubmission | OwnerListingSubmission | OwnerUpdateSubmission;

/** The JSON body an app sends to the intake. */
export type FeedbackSubmission =
  | ReportSubmission
  | ReviewSubmission
  | CheckSubmission
  | ReviewReportSubmission
  | PhotoSubmission
  | PhotoReportSubmission
  | PhotoErasureSubmission
  | PhotoRemovalSubmission
  | PhotoVoteSubmission
  | PhotoHeroSubmission
  | ReviewErasureSubmission
  | WithdrawSubmission;

/** Every body the intake accepts. */
export type Submission = FeedbackSubmission | OwnerSubmission;

/**
 * A submission as the intake stores it in `inbox/pending/<yyyy-mm-dd>/fb_<ulid>.json`:
 * the validated submission with `device` replaced by its salted hash, plus the
 * id, the time it arrived and the app name taken from the app key.
 */
export type StoredFeedback =
  | (DistributiveOmit<Exclude<FeedbackSubmission, PhotoSubmission | PhotoHeroSubmission>, "device" | "contributor"> & StoredFields)
  | (Omit<PhotoSubmission, "device" | "contributor" | "photo"> & StoredFields & { photo: StoredPhotoFiles })
  | (Omit<PhotoHeroSubmission, "device" | "contributor" | "token"> & StoredFields & { /** The intake's owner check said the token is the place's approved owner's. */ owner_checked: true });

/**
 * An owner submission as stored. A claim or listing gains the `code` the owner
 * shows on their page. Every owner submission holds `token_sha256`, the
 * SHA-256 (hex) of the owner's token, and never the token itself.
 */
export type StoredOwnerSubmission =
  | (Omit<OwnerClaimSubmission, "device"> & OwnerStoredFields & { code: string; token_sha256: string })
  | (Omit<OwnerListingSubmission, "device"> & OwnerStoredFields & { code: string; token_sha256: string })
  | (Omit<OwnerUpdateSubmission, "device" | "token"> & OwnerStoredFields & { token_sha256: string });

type OwnerStoredFields = Omit<StoredFields, "contributor" | "signed_in" | "attested" | "human_checked" | "attest_key" | "intake">;

/** Everything that can be in `inbox/pending/`. */
export type StoredSubmission = StoredFeedback | StoredOwnerSubmission;

interface StoredFields {
  id: string;
  /** SHA-256 of salt and device, first 16 hex characters. */
  device: string;
  /**
   * SHA-256 of salt and the client's network (IPv4 /24 or IPv6 /48), first 16
   * hex characters. Absent when the intake saw no client address.
   */
  origin?: string;
  /** ISO 8601 UTC time the intake accepted it. */
  received: string;
  /** App name from the app key list, for example `example-app`. */
  app: string;
  /**
   * In place of the app's own value: `ctr_` and the first 16 hex characters of
   * SHA-256 of salt, app name and the contributor the app sent. On an iOS
   * submission without one, the same hash of the attested key id. Published
   * with reviews.
   */
  contributor?: string;
  /**
   * How the install was proven: `app_attest` or `play_integrity`. Absent when
   * the app key does not require attestation.
   */
  attested?: "app_attest" | "play_integrity";
  /**
   * A person passed a human check (Turnstile) on the form that sent it.
   * This is not attestation: the item is weighed as an unattested one.
   * Absent when the app key does not require a human check.
   */
  human_checked?: true;
  /**
   * The app sent `contributor`: the traveller is signed in to an account, and
   * the stored id is not a stand-in made from the install or its attested
   * key. Only such items earn and use trust from a track record. Absent otherwise.
   */
  signed_in?: true;
  /** `ak_` and 16 hex characters of the salted App Attest key id: a second signal beside the contributor. */
  attest_key?: string;
  /**
   * The review carried a contributor proof that the intake checked against
   * the app key's `contributor_proof_key`: the app's server said the
   * signed-in account is this contributor. Absent otherwise.
   */
  proved?: true;
  /**
   * What the intake decided at send time, on the fact reports, contact
   * reports and new places it decides. An item it held for a check
   * (`text_check`, `link_check`, `ai_check`, `daily_cap`, `repeated_text`,
   * `check_unavailable` or `network_reputation`) never goes into the data
   * on its own: the AI reviewer decides one held for `network_reputation`
   * or `repeated_text`, and a person the rest. Any other report, a review or
   * a check carries it only when the intake held it for its network
   * (`network_reputation`, or `check_unavailable` when the blocklist could
   * not be read) or, on a review, for `repeated_text`. Absent on other items
   * and on items stored before the intake decided any.
   */
  intake?: StoredIntakeDecision;
  /**
   * The intake withheld the photo at the photo server when it took this item:
   * a photo report whose reason is on the photo service's withhold list, a
   * photo removal from the photo's own contributor, or an erasure (every photo
   * from the contributor). Absent otherwise.
   */
  withheld?: true;
  /**
   * Sent by the photo service's own backend with its operator token
   * (`POST /v1/photos/erase`), not by an install: an erasure for an account
   * deleted outside the app. Its `device` stands for the operator.
   */
  operator?: true;
}

/**
 * The intake's send-time decision, as the inbox stores it. On an item held
 * for a reason of the rules, `links: "passed"` says the links it would set
 * passed the link rules and URLhaus at send time. A held item that sets a
 * link without it goes to a person.
 */
export type StoredIntakeDecision = { state: "live" } | { state: "held"; held_reason: HeldReason; links?: "passed" };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Success response from the intake. */
export interface AcceptedResponse {
  id: string;
}

/** Response to an owner claim or listing. Keep `token`: it is shown once and never stored. */
export interface OwnerClaimResponse {
  id: string;
  /** Short code to show on the page at `proof_url`, for example `OCDB-7KQ2`. */
  code: string;
  token: string;
}
