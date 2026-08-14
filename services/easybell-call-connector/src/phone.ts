import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";
import type { MatchStatus } from "./calls.js";

export interface CompanyPhoneRecord {
  id: string;
  phone: unknown;
}

export interface PersonPhoneRecord {
  companyId: string | null;
  id: string;
  phones: unknown;
}

export interface PhoneMatch {
  companyId: string | null;
  matchStatus: MatchStatus;
  personId: string | null;
}

export function normalizePhone(
  value: string,
  defaultCountry: CountryCode,
  callingCode?: string,
  countryCode?: string,
): string | undefined {
  const number = value.trim();
  if (!number) return undefined;
  const supportedCountry = countryCode?.toUpperCase();
  const region = supportedCountry && isSupportedCountry(supportedCountry)
    ? supportedCountry
    : defaultCountry;
  const regional = parsePhoneNumberFromString(number, region);
  if (regional?.isValid()) return regional.number;
  if (!number.startsWith("+") && callingCode) {
    const international = parsePhoneNumberFromString(`${callingCode.trim()}${number}`);
    if (international?.isValid()) return international.number;
  }
  return undefined;
}

export function matchPersonByExactPhone(
  externalPhoneE164: string | null,
  people: PersonPhoneRecord[],
  defaultCountry: CountryCode,
): PhoneMatch {
  if (externalPhoneE164 === null) {
    return { companyId: null, matchStatus: "ANONYMOUS", personId: null };
  }

  const matches = people.filter((person) =>
    phoneValues(person.phones, defaultCountry).has(externalPhoneE164)
  );
  if (matches.length === 0) {
    return { companyId: null, matchStatus: "NO_MATCH", personId: null };
  }
  if (matches.length > 1) {
    return { companyId: null, matchStatus: "AMBIGUOUS", personId: null };
  }
  const person = matches[0];
  if (!person) throw new Error("Exact phone match disappeared");
  return {
    companyId: person.companyId,
    matchStatus: "MATCHED",
    personId: person.id,
  };
}

export function matchCompanyByExactPhone(
  externalPhoneE164: string | null,
  companies: CompanyPhoneRecord[],
  defaultCountry: CountryCode,
): PhoneMatch {
  if (externalPhoneE164 === null) {
    return { companyId: null, matchStatus: "ANONYMOUS", personId: null };
  }

  const matches = companies.filter((company) =>
    phoneValues(company.phone, defaultCountry).has(externalPhoneE164)
  );
  if (matches.length === 0) {
    return { companyId: null, matchStatus: "NO_MATCH", personId: null };
  }
  if (matches.length > 1) {
    return { companyId: null, matchStatus: "AMBIGUOUS", personId: null };
  }
  const company = matches[0];
  if (!company) throw new Error("Exact phone match disappeared");
  return {
    companyId: company.id,
    matchStatus: "MATCHED",
    personId: null,
  };
}

function phoneValues(value: unknown, defaultCountry: CountryCode): Set<string> {
  const result = new Set<string>();
  if (!isRecord(value)) return result;
  addPhone(
    result,
    value.primaryPhoneNumber,
    value.primaryPhoneCallingCode,
    value.primaryPhoneCountryCode,
    defaultCountry,
  );
  if (Array.isArray(value.additionalPhones)) {
    for (const additional of value.additionalPhones) {
      if (typeof additional === "string") {
        addPhone(result, additional, undefined, undefined, defaultCountry);
      } else if (isRecord(additional)) {
        addPhone(
          result,
          additional.number,
          additional.callingCode,
          additional.countryCode,
          defaultCountry,
        );
      }
    }
  }
  return result;
}

function addPhone(
  values: Set<string>,
  number: unknown,
  callingCode: unknown,
  countryCode: unknown,
  defaultCountry: CountryCode,
): void {
  if (typeof number !== "string") return;
  const normalized = normalizePhone(
    number,
    defaultCountry,
    typeof callingCode === "string" ? callingCode : undefined,
    typeof countryCode === "string" ? countryCode : undefined,
  );
  if (normalized) values.add(normalized);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
