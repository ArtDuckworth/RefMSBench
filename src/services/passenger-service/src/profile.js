export const DEFAULT_STATUS_ACTIVE = "active";
export const PASSENGER_LIST_LIMIT = 100;

export function updateProfile(id, previous, fields) {
  return {
    ...previous,
    passengerId: id,
    status: previous?.status || DEFAULT_STATUS_ACTIVE,
    displayName: fields.displayName,
    phoneNumber: fields.phoneNumber,
    preferences: Object.hasOwn(fields, "preferences") ? fields.preferences : previous?.preferences,
    defaultPaymentMethodId: fields.defaultPaymentMethodId || previous?.defaultPaymentMethodId,
  };
}
