from app.core.config import settings


def test_feedback_settings_have_defaults() -> None:
    assert settings.FEEDBACK_MEDIA_BUCKET == "feedback-media"
    assert settings.FEEDBACK_MAX_IMAGE_BYTES == 10 * 1024 * 1024
    assert settings.FEEDBACK_MAX_VIDEO_BYTES == 50 * 1024 * 1024
