-- Feature 2: scheduling settings.
-- The whole scheduling configuration is ONE row in system_settings (key 'scheduling'), so a save is
-- one atomic update and has one version. No tables or columns change.
--
-- "version" counts saved changes (1, 2, 3, ...). Administrators send it back as If-Match when saving,
-- so a save based on an outdated copy is refused instead of silently overwriting someone else's change.
-- (updated_at is deliberately not used for this: the updated_at trigger records the transaction START
-- time, which can go backwards when two saves overlap.)
--
-- These values are PLACEHOLDERS, not approved office policy: "policyStatus" says so until the office
-- approves them. There are no sample holidays; administrators add real ones.
-- Day numbers: 0 = Sunday ... 6 = Saturday. Times are Asia/Manila ('HH:mm'); null = closed.
INSERT INTO system_settings (key, value)
VALUES (
    'scheduling',
    $json$
    {
        "version": 1,
        "policyStatus": "placeholder",
        "workingHours": [
        { "label": "Mon–Fri", "daysOfWeek": [1, 2, 3, 4, 5], "start": "08:00", "end": "17:00" },
        { "label": "Sat–Sun", "daysOfWeek": [0, 6], "start": null, "end": null }
        ],
        "defaultDurationMinutes": 60,
        "bufferMinutes": 0,
        "requireReasonOnRejectCancel": true,
        "emailOnDecision": true,
        "sendAcknowledgement": true,
        "retentionMonths": 24,
        "unavailable": []
    }
    $json$::jsonb
)
ON CONFLICT (key) DO NOTHING;
