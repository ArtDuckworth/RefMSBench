const notification = db.getSiblingDB("notification");
notification.dropDatabase();
for (const name of ["notification_history", "driver_offer_attempts", "message_inbox", "message_outbox"]) {
  notification.createCollection(name);
}
