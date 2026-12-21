"""Exercise the bundled Kokoro HTTP contract at its neural-model boundary."""

import io
import sys
import threading
import types
import wave
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest
from fastapi.testclient import TestClient

import app


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("LOCAL_TTS_ENGINE", raising=False)

    def pipeline(_text, voice):
        yield None, None, np.array([0.0, 0.25], dtype=np.float32)
        yield None, None, np.array([-0.25, 0.0], dtype=np.float32)

    monkeypatch.setattr(app, "_get_pipeline", lambda _language: pipeline)
    with TestClient(app.create_app()) as http:
        yield http


def test_catalogue_and_health_describe_the_bundled_engine(client):
    assert client.get("/health").json() == {"status": "ok", "engine": "kokoro"}
    voices = client.get("/voices").json()["voices"]
    assert any(voice["id"] == "af_heart" for voice in voices)
    assert "de" not in {voice["language"] for voice in voices}


def test_synthesis_preserves_native_rate_and_all_pcm_chunks(client):
    response = client.post(
        "/tts",
        json={
            "text": "Hello there.",
            "voice": "af_heart",
            "language": "en-US",
            "model": "kokoro",
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content), "rb") as audio:
        assert audio.getnchannels() == 1
        assert audio.getsampwidth() == 2
        assert audio.getframerate() == 24000
        assert np.frombuffer(
            audio.readframes(audio.getnframes()), dtype="<i2"
        ).tolist() == [0, 8192, -8192, 0]


@pytest.mark.parametrize(
    "payload,status",
    [
        ({"text": ""}, 422),
        ({"text": "   "}, 422),
        ({"text": "x" * 4097}, 422),
        ({"text": "Hello", "voice": "uninstalled"}, 400),
        ({"text": "Hello", "voice": "af_heart", "language": "de"}, 400),
        ({"text": "Hello", "model": "uninstalled"}, 400),
    ],
)
def test_invalid_requests_do_not_produce_audio(client, payload, status):
    response = client.post("/tts", json=payload)
    assert response.status_code == status
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize("engine", ["piper", "unknown"])
def test_an_unsupported_explicit_engine_fails_instead_of_switching(monkeypatch, engine):
    monkeypatch.setenv("LOCAL_TTS_ENGINE", engine)
    with pytest.raises(ValueError, match="only Kokoro"):
        app.create_app()


def test_empty_model_output_is_an_http_failure(client, monkeypatch):
    monkeypatch.setattr(
        app, "_get_pipeline", lambda _language: lambda *_args, **_kwargs: iter(())
    )
    response = client.post("/tts", json={"text": "Hello"})
    assert response.status_code == 500
    assert "no audio" in response.json()["detail"]


def test_concurrent_languages_share_the_pipeline_selected_model(monkeypatch):
    models = []
    started = threading.Event()
    release = threading.Event()

    class FakeKPipeline:
        def __init__(self, *, lang_code: str, model: object | None = None):
            self.lang_code = lang_code
            self.model = object() if model is None else model
            models.append(self.model)

        def __call__(self, text: str, voice: str):
            assert voice.startswith(self.lang_code)
            if text == "hold":
                started.set()
                assert release.wait(5)
            if text == "fail":
                raise RuntimeError("synthesis failed")
            yield None, None, np.ones(8, dtype=np.float32)

    monkeypatch.setitem(
        sys.modules, "kokoro", types.SimpleNamespace(KPipeline=FakeKPipeline)
    )
    monkeypatch.setattr(app, "_pipelines", {})
    monkeypatch.setattr(app, "_SYNTH_WAIT_SECONDS", 0.05)
    with TestClient(app.create_app()) as http, ThreadPoolExecutor(1) as executor:
        pending = executor.submit(http.post, "/tts", json={"text": "hold"})
        try:
            assert started.wait(5)
            assert http.get("/health").status_code == 200
            assert http.get("/voices").status_code == 200
            busy = http.post("/tts", json={"text": "Olá", "voice": "pf_dora"})
            assert busy.status_code == 503
        finally:
            release.set()
        assert pending.result().status_code == 200
        with pytest.raises(RuntimeError, match="synthesis failed"):
            http.post("/tts", json={"text": "fail"})
        for voice in ("bf_emma", "pf_dora", "af_heart"):
            assert (
                http.post("/tts", json={"text": "Hello", "voice": voice}).status_code
                == 200
            )
    assert len(models) == 3
    assert models[0] is models[1] is models[2]
