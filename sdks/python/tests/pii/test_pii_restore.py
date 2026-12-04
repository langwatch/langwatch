"""Unit coverage for restoring numbered PII placeholders on the client."""

import json

from langwatch.pii import StreamRestorer, restore, restore_json_text, restore_text

MAPPING = {"[NAME_1]": "Alice Smith", "[EMAIL_1]": "alice@acme.com", "[NAME_2]": 'Bob "B" Jones'}


def test_restores_known_placeholders_and_leaves_unknown_ones():
    assert (
        restore_text("Hi [NAME_1], mail [EMAIL_1] or [PHONE_9]", MAPPING)
        == "Hi Alice Smith, mail alice@acme.com or [PHONE_9]"
    )


def test_leaves_brackets_that_are_not_placeholders():
    assert restore_text("list[0] and [name_1] and [NAME]", MAPPING) == "list[0] and [name_1] and [NAME]"


def test_json_restore_escapes_values_so_the_json_stays_valid():
    arguments = '{"to": "[NAME_2]", "cc": "[EMAIL_1]"}'
    restored = restore_json_text(arguments, MAPPING)
    assert json.loads(restored) == {"to": 'Bob "B" Jones', "cc": "alice@acme.com"}


def test_deep_restore_walks_dicts_lists_and_json_strings():
    value = {
        "message": "Dear [NAME_1]",
        "recipients": ["[EMAIL_1]", ("[NAME_2]",)],
        "arguments": '{"name": "[NAME_2]"}',
        "count": 3,
        "flag": None,
    }
    restored = restore(value, MAPPING)
    assert restored == {
        "message": "Dear Alice Smith",
        "recipients": ["alice@acme.com", ('Bob "B" Jones',)],
        "arguments": json.dumps({"name": 'Bob "B" Jones'}),
        "count": 3,
        "flag": None,
    }
    assert value["message"] == "Dear [NAME_1]"


def test_stream_restorer_never_splits_a_placeholder():
    restorer = StreamRestorer(MAPPING)
    chunks = ["Hello [NA", "ME_", "1], your mail is [", "EMAIL_1]", "."]
    emitted = [restorer.push(chunk) for chunk in chunks]
    emitted.append(restorer.flush())
    assert emitted[0] == "Hello "
    assert "".join(emitted) == "Hello Alice Smith, your mail is alice@acme.com."
    for piece in emitted:
        assert "[NA" not in piece and "[EMAIL" not in piece


def test_stream_restorer_releases_brackets_that_cannot_be_placeholders():
    restorer = StreamRestorer(MAPPING)
    assert restorer.push("items[") == "items"
    assert restorer.push("0] done") == "[0] done"
    assert restorer.flush() == ""


def test_stream_restorer_flushes_an_unfinished_tail():
    restorer = StreamRestorer(MAPPING)
    assert restorer.push("ends with [NAME") == "ends with "
    assert restorer.flush() == "[NAME"


def test_stream_restorer_in_json_mode_escapes_values():
    restorer = StreamRestorer(MAPPING, json_mode=True)
    text = restorer.push('{"to": "[NAM') + restorer.push('E_2]"}') + restorer.flush()
    assert json.loads(text) == {"to": 'Bob "B" Jones'}


def test_escaped_placeholders_come_back_as_typed_never_as_a_value():
    assert restore_text("I typed [NAME_1_LITERAL], I am [NAME_1]", MAPPING) == (
        "I typed [NAME_1], I am Alice Smith"
    )
    assert restore_text("[NAME_1_LITERAL_LITERAL]", MAPPING) == "[NAME_1_LITERAL]"
    assert json.loads(restore_json_text('{"to": "[EMAIL_1_LITERAL]"}', MAPPING)) == {
        "to": "[EMAIL_1]"
    }
    assert restore_text("[NAME_1_LITERAL]", {}) == "[NAME_1]"
