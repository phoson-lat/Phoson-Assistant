import io

from fastapi.testclient import TestClient
from PIL import Image

from backend.main import app


def png_bytes():
    stream = io.BytesIO()
    Image.new("RGB", (2, 2), "red").save(stream, format="PNG")
    return stream.getvalue()


def test_avatar_requires_authentication():
    client = TestClient(app)
    assert client.post("/users/me/avatar", files={"file": ("x.png", png_bytes())}).status_code == 401
    assert client.get("/users/me/avatar").status_code == 401


def test_avatar_rejects_fake_image(monkeypatch):
    from backend.api.auth import current_user
    from backend.schemas.auth import CurrentUser
    app.dependency_overrides[current_user] = lambda: CurrentUser(id=1, display_name="Test", email="test@example.com", is_admin=True)
    try:
        response = TestClient(app).post("/users/me/avatar", files={"file": ("x.png", b"not an image")})
        assert response.status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_no_avatar_is_an_empty_answer_not_an_error(monkeypatch):
    from backend.api import avatar as avatar_api
    from backend.api.auth import current_user
    from backend.schemas.auth import CurrentUser

    class NoRows:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def get(self, model, key):
            return None

    monkeypatch.setattr(avatar_api, "SessionLocal", NoRows)
    app.dependency_overrides[current_user] = lambda: CurrentUser(id=1, display_name="Test", email="test@example.com", is_admin=True)
    try:
        response = TestClient(app).get("/users/me/avatar")
        assert (response.status_code, response.content) == (204, b"")
    finally:
        app.dependency_overrides.clear()
