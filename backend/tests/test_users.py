import unittest

from pydantic import ValidationError

from backend.schemas.user import (
    NotificationPreferences,
    QuietHours,
    UserPreferences,
    UserPreferencesPatch,
    UserProfile,
    UserProfilePatch,
)


class UserSchemaTests(unittest.TestCase):
    def test_profile_validates_trimmed_name_and_email(self):
        profile = UserProfile(display_name="  Ada Lovelace  ", email="ada@example.org")
        self.assertEqual(profile.display_name, "Ada Lovelace")
        self.assertEqual(profile.email, "ada@example.org")

    def test_profile_rejects_invalid_or_extra_fields(self):
        for payload in (
            {"display_name": "   ", "email": "ada@example.org"},
            {"display_name": "Ada", "email": "not-an-email"},
            {"display_name": "Ada", "email": "ada@example.org", "password": "secret"},
        ):
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                UserProfile.model_validate(payload)

    def test_profile_patch_is_partial_but_rejects_null(self):
        self.assertEqual(UserProfilePatch.model_validate({}).model_dump(exclude_unset=True), {})
        with self.assertRaises(ValidationError):
            UserProfilePatch.model_validate({"email": None})

    def test_preferences_defaults_and_valid_timezone(self):
        preferences = UserPreferences(timezone="America/Chicago")
        self.assertEqual(preferences.language, "en")
        self.assertTrue(preferences.notifications.enabled)
        self.assertIsInstance(preferences.notifications, NotificationPreferences)

    def test_preferences_reject_invalid_values_and_extra_fields(self):
        for payload in ({"timezone": "Mars/Olympus"}, {"language": "not a tag"},
                        {"timezone": "UTC", "admin": True}):
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                UserPreferences.model_validate(payload)

    def test_preferences_patch_rejects_null_for_nonnullable_fields(self):
        for field in ("language", "timezone", "notifications"):
            with self.subTest(field=field), self.assertRaises(ValidationError):
                UserPreferencesPatch.model_validate({field: None})
        self.assertIsNone(UserPreferencesPatch.model_validate(
            {"notifications": {"quiet_hours": None}}
        ).notifications.quiet_hours)

    def test_preferences_patch_validates_nested_notification_settings(self):
        result = UserPreferencesPatch.model_validate({
            "notifications": {"enabled": False, "quiet_hours": {"start": "22:00", "end": "07:30"}}
        })
        self.assertEqual(result.notifications.quiet_hours.start.hour, 22)
        with self.assertRaises(ValidationError):
            UserPreferencesPatch.model_validate({"notifications": {"surprise": True}})

    def test_quiet_hours_must_be_distinct_local_hhmm(self):
        self.assertIsNotNone(QuietHours(start="22:00", end="06:00"))
        for payload in ({"start": "08:00", "end": "08:00"},
                        {"start": "08:00:30", "end": "09:00"},
                        {"start": "08:00+02:00", "end": "09:00"}):
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                QuietHours.model_validate(payload)


if __name__ == "__main__":
    unittest.main()
