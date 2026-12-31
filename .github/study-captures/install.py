"""Install a single native screenshot test in an isolated source archive."""

from __future__ import annotations

import argparse
import json
import os
from hashlib import sha256
from pathlib import Path
from tempfile import gettempdir
from textwrap import indent

HERE = Path(__file__).resolve().parent
COURSE_ID = "daily-german"
BLANK_ID = "german-notes"
STAMP = "2026-06-12T10:00:00Z"
CARDS = "FLASHCARDS"
MEANING = "MEANING_RECALL"
WORD = "WORD_RECALL"
LISTENING = "LISTENING_RECALL"
MODES = (CARDS, MEANING, WORD, LISTENING)
WORDS = (
    ("Bahnhof", "train station", "due"),
    ("Fahrkarte", "ticket", "due"),
    ("Fahrplan", "", "unseen"),
    ("Gleis", "platform", "unseen"),
    ("Koffer", "suitcase", "strong"),
    ("Zug", "train", "unseen"),
)


def as_swift(payload: object) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    if '"#' in raw or "\\#" in raw:
        raise ValueError("Unsafe Swift literal")
    return '#"' + raw + '"#'


def identifier(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def course(key: str, lang: str, level: str, title: str) -> dict[str, object]:
    return dict(
        id=key, nativeLang="en", targetLang=lang, currentLevel=level,
        startLevel=level, placementSource="MANUAL", classes=[],
        curriculum={"title": title},
    )


def dictionary(blank: bool) -> dict[str, object]:
    entries = []
    for index, (lemma, meaning, state) in enumerate(WORDS):
        if blank and meaning:
            continue
        word = dict(
            id=identifier(100 + index), lemma=lemma, translation=meaning,
            partOfSpeech="noun", acceptedMeanings=["station"] if index == 0 else [],
            pronunciation=None, dueAt=None,
            state=state, mastery={"unseen": 0, "due": 0.45, "strong": 0.94}[state],
            reviews={"unseen": 0, "due": 2, "strong": 7}[state],
            lastReviewed=None if state == "unseen" else "2026-06-05T12:00:00Z",
            sourceCount=0, sources=[],
        )
        entries.append(word)
    counts = dict(
        total=len(entries), hasStudyWords=not blank, unseen=1 if blank else 3,
        due=0 if blank else 2, strong=0 if blank else 1,
        delayedRecall=dict(correct=0, total=0) if blank else dict(correct=6, total=8),
    )
    return dict(
        words=entries, total=len(entries), page=1, pages=1, counts=counts,
        vocabularySupport=None, materials=[],
    )


def study(
    mode: str, answered: int, *, saved: bool = False, all_known: bool = False,
) -> dict[str, object]:
    cards = []
    flashcards = mode == CARDS
    for index, (lemma, meaning, _) in enumerate(WORDS[:2]):
        prompt = lemma
        if mode == WORD:
            prompt = meaning
        if mode == LISTENING:
            prompt = "Listen, then write its meaning."
        feedback = None
        if index < answered:
            correct = all_known or index == 1
            feedback = dict(
                lemma=lemma, meaning=meaning, acceptedMeanings=[] if index else ["station"],
                outcome="STUDIED" if flashcards else "ANSWERED",
                answer="" if flashcards else (meaning if correct else "train"),
                correct=None if flashcards else correct, reviewedAt=STAMP,
            )
            if flashcards:
                feedback["selfRating"] = "KNOWN" if correct else "UNKNOWN"
        cards.append(dict(id=identifier(300 + index), prompt=prompt, feedback=feedback))
    result: dict[str, object] = dict(
        status="ready_vocabulary", kind="VOCAB", mode=mode,
        sessionId=identifier(20 if saved else MODES.index(mode) + 1),
        courseId=COURSE_ID, profileId="layout-learner",
        nativeLang="en", targetLang="de", selfRatingSupported=True,
        progressRevision=answered, writingDrafts={}, cards=cards, receipt=None,
    )
    if flashcards:
        result["focus"] = "SWIPE"
        unknown = int(answered > 0 and not all_known)
        result["ratingSummary"] = dict(
            known=answered - unknown, unknown=unknown, studied=0,
        )
    if saved:
        result["practiceOnly"] = True
    if mode == MEANING:
        result["focus"] = "DUE"
    if answered == 2:
        result["receipt"] = dict(
            version=1, type="VOCABULARY_STUDY", mode=mode, completedAt=STAMP,
            score=None if flashcards else 0.5, reviewed=0 if flashcards else 2,
            total=2, correct=0 if flashcards else 1, studied=2 if flashcards else 0,
        )
    return result


def responses() -> dict[str, object]:
    active = course(COURSE_ID, "de", "A2", "Everyday German")
    active["activeClassId"] = identifier(77)
    active["classes"] = [
        dict(
            id=identifier(77), order=1, status="AVAILABLE", attempt=1,
            lesson=dict(title="At the train station", level="A2"),
        )
    ]
    courses = [
        active,
        course("travel-spanish", "es", "A1", "Spanish for travel"),
        course(BLANK_ID, "de", "A2", "German travel notes"),
    ]
    agent = dict(
        id="speech", category="audio", label="Speech", shortLabel="Speech",
        status="ready", detail="Speech practice", limitReached=False,
        windows=[dict(label="7d", usedPercent=32, remainingPercent=68)],
        refreshedAt=STAMP,
    )
    payloads: dict[str, object] = {
        "courses": {"courses": courses},
        "agentUsage": dict(providers=[agent], refreshedAt=STAMP, cacheTtlSeconds=300),
        "activity": dict(
            timeZone="UTC", todayIso="2026-06-12", currentStreak=3,
            longestStreak=5, days={
                "2026-06-10": {"vocab": 2},
                "2026-06-11": {"class": 1},
                "2026-06-12": {"vocab": 3},
            },
        ),
        "overview": dict(
            due=dict(vocab=2, grammar=0), totalVocab=len(WORDS),
            recent=[dict(
                id=identifier(1), kind="VOCAB", status="ACTIVE",
                vocabularyFormat=CARDS, startedAt=STAMP,
            )],
        ),
        "notes": dict(body="At the station, ask for a ticket to Berlin.", materials=[]),
        "topics": dict(topics=[dict(query="train travel", label="Travel")]),
        "dictionary": dictionary(False),
        "blank": dictionary(True),
    }
    for number, name in enumerate(["refill", "initial"]):
        payloads[name] = dict(
            status="AVAILABLE", canRetry=False,
            **({"nextSwipeId": identifier(33)} if not number else {}),
            request=dict(
                operationId=identifier(30 + number), generation=1,
                triggerSessionId=None if number else identifier(1),
                sourceHash="a" * 64,
            ),
        )
    for number, name in [(19, "knownRefill"), (21, "retryRefill")]:
        failed = name == "retryRefill"
        response = dict(
            status="FAILED" if failed else "AVAILABLE", canRetry=failed,
            nextSwipeId=identifier(40 + number),
            request=dict(
                operationId=identifier(70 + number),
                generation=2 if failed else 1,
                triggerSessionId=identifier(number), sourceHash="b" * 64,
            ),
        )
        if failed:
            response["error"] = "New words could not be prepared. You can try again."
        payloads[name] = response
    return payloads


def exactly_once(source: str, match: str, replacement: str) -> str:
    if source.count(match) != 1:
        raise ValueError(f"Expected a unique marker: {match!r}")
    return source.replace(match, replacement, 1)


def fixtures(source: str, focused: bool) -> str:
    payloads = responses()
    sessions = {
        "cards": study(CARDS, 0), "revealed": study(CARDS, 1),
        "ratings": study(CARDS, 2), "meaning": study(MEANING, 0),
        "correction": study(MEANING, 1), "results": study(MEANING, 2),
        "word": study(WORD, 0), "listening": study(LISTENING, 0),
        "known": dict(study(CARDS, 2, all_known=True), sessionId=identifier(19)),
        "retry": dict(study(CARDS, 2), sessionId=identifier(21)),
    }
    if focused:
        sessions["saved"] = study(CARDS, 0, saved=True)
    else:
        for session in sessions.values():
            session.pop("focus", None)
    base = "/api/v1/courses/" + COURSE_ID
    blank = "/api/v1/courses/" + BLANK_ID
    routes = {
        "/api/v1/agent-usage": "agentUsage",
        "/api/v1/learn/activity": "activity",
        base + "/practice": "overview",
        base + "/topics": "topics",
        base + "/notes": "notes",
        base + "/vocabulary": "dictionary",
        blank + "/vocabulary": "blank",
        blank + "/vocabulary/refill": "initial",
    }
    for suffix, key in [("practice", "overview"), ("topics", "topics"), ("notes", "notes")]:
        routes[blank + "/" + suffix] = key
    switch = '        switch (request.httpMethod ?? "GET", url.path) {'
    cases = "".join(
        f'\n        case ("GET", "{route}"):\n            status = 200\n'
        f"            body = NativeEvidence.{key}" for route, key in routes.items()
    )
    cases += f"""
        case ("GET", "{base}/vocabulary/refill"):
            status = 200
            switch url.query {{
            case "sessionId={identifier(19)}": body = NativeEvidence.knownRefill
            case "sessionId={identifier(21)}": body = NativeEvidence.retryRefill
            default: body = NativeEvidence.refill
            }}"""
    source = exactly_once(source, switch, switch + cases)
    source = exactly_once(source, 'body = #"{"courses":[]}"#', "body = NativeEvidence.courses")
    fields = "\n".join(
        f"    static let {key} = {as_swift(payload)}"
        for key, payload in {**payloads, **sessions}.items()
    )
    return source + "\nenum NativeEvidence {\n" + fields + "\n}\n"


def install(root: Path, check: bool) -> None:
    allowed = [Path("/tmp"), Path(gettempdir())]
    if os.environ.get("RUNNER_TEMP"):
        allowed.append(Path(os.environ["RUNNER_TEMP"]))
    if not any(directory.resolve() in root.parents for directory in allowed):
        raise ValueError("Expected a disposable archive in temporary storage")
    if any((directory / ".git").exists() for directory in [root, *root.parents]):
        raise ValueError("Use git archive in a clean temporary directory")
    sources = root / "Sources"
    tests = root / "Tests/Design"
    model = (sources / "Models/SottoVocabularyStudy.swift").read_text()
    focused = "enum SottoVocabularyFocus:" in model
    print("Layout:", "focused" if focused else "classic")
    updates: dict[Path, str] = {}
    visibility = {
        sources / "Views/Learn/CourseListView.swift": "CourseDetailPane",
    }
    if not focused:
        visibility[sources / "Views/Practice/VocabularyDictionaryView.swift"] = "VocabularyMeaningEditor"
    for path, name in visibility.items():
        original = path.read_text()
        symbol = f"struct {name}: View {{"
        revised = exactly_once(original, "private " + symbol, symbol)
        if exactly_once(revised, symbol, "private " + symbol) != original:
            raise ValueError("The view implementation changed")
        updates[path] = revised
    # Supply only the selected mode on first load. The real picker computes
    # its own admission and renders the controls, notice and accessible hints.
    picker = sources / "Views/Practice/VocabularyStudyPicker.swift"
    original = picker.read_text()
    initial = "if dictionary == nil && pending == nil { mode = preferredReview }"
    selected = """if dictionary == nil && pending == nil {
                    mode = Self.evidenceMode ?? preferredReview
                    if Self.evidenceMode != nil { Self.evidenceChoice = admission(focus: nil) }
                }"""
    inputs = """
extension VocabularyStudyPicker {
    @MainActor static var evidenceMode: SottoVocabularyMode?
    @MainActor static var evidenceChoice: SottoVocabularyAdmission?
}
"""
    revised = exactly_once(original, initial, selected) + inputs
    if exactly_once(revised.removesuffix(inputs), selected, initial) != original:
        raise ValueError("Unexpected change to picker implementation")
    updates[picker] = revised
    fixture_file = tests / "LayoutFixtures.swift"
    updates[fixture_file] = fixtures(fixture_file.read_text(), focused)
    test = tests / "LayoutAppearanceTests.swift"
    source = test.read_text()
    if "testNativeVocabularyEvidence" in source:
        raise ValueError("Test already installed")
    methods = (HERE / "Evidence.swift").read_text()
    if focused:
        methods = exactly_once(methods, "let content = editor", "let content = NavigationStack { editor }")
        methods = exactly_once(
            methods, '("13-listening", NativeEvidence.listening),',
            '("13-listening", NativeEvidence.listening),\n        ("15-saved", NativeEvidence.saved),',
        )
    header = "final class LayoutAppearanceTests: XCTestCase {"
    updates[test] = exactly_once(source, header, header + "\n" + indent(methods, "    ") + "\n")
    for path, text in updates.items():
        if path.resolve() != path or not path.is_file():
            raise ValueError("Unexpected destination")
        print(sha256(text.encode()).hexdigest(), path.relative_to(root))
    if check:
        return
    for path, text in updates.items():
        path.write_text(text)
        if path.read_bytes() != text.encode():
            raise ValueError(f"Incomplete fixture at {path.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ios", type=Path, help="apps/ios from a fresh git archive")
    parser.add_argument("--check", action="store_true", help="Validate without writing")
    args = parser.parse_args()
    install(args.ios.resolve(), args.check)
