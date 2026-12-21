package realtime

import (
	"bytes"
	"errors"
	"math"
	"testing"
)

func TestVarUintRoundTrip(t *testing.T) {
	values := []uint64{
		0,
		1,
		127,
		128,
		129,
		255,
		16383,
		16384,
		1<<32 - 1,
		1 << 40,
		math.MaxUint64,
	}

	for _, want := range values {
		enc := AppendVarUint(nil, want)
		got, n, err := ReadVarUint(enc)
		if err != nil {
			t.Fatalf("ReadVarUint(%d) failed: %v", want, err)
		}
		if got != want || n != len(enc) {
			t.Fatalf("round trip mismatch for %d: got=%d n=%d len=%d", want, got, n, len(enc))
		}
	}
}

func TestVarUintErrors(t *testing.T) {
	if _, _, err := ReadVarUint(nil); !errors.Is(err, ErrTruncated) {
		t.Fatalf("expected ErrTruncated for empty input, got %v", err)
	}
	if _, _, err := ReadVarUint([]byte{0x80, 0x80}); !errors.Is(err, ErrTruncated) {
		t.Fatalf("expected ErrTruncated for unterminated varuint, got %v", err)
	}
	overflow := bytes.Repeat([]byte{0x80}, 10)
	overflow = append(overflow, 0x01)
	if _, _, err := ReadVarUint(overflow); !errors.Is(err, ErrVarUintLimit) {
		t.Fatalf("expected ErrVarUintLimit, got %v", err)
	}
	tooLargeLast := append(bytes.Repeat([]byte{0xff}, 9), 0x02)
	if _, _, err := ReadVarUint(tooLargeLast); !errors.Is(err, ErrVarUintLimit) {
		t.Fatalf("expected ErrVarUintLimit for 10th byte > 1, got %v", err)
	}
}

func TestVarBytesAndString(t *testing.T) {
	payload := []byte{0x01, 0x02, 0x03, 0xfe, 0xff}
	enc := AppendVarBytes(nil, payload)
	got, n, err := ReadVarBytes(enc)
	if err != nil || n != len(enc) || !bytes.Equal(got, payload) {
		t.Fatalf("ReadVarBytes mismatch: got=%x n=%d err=%v", got, n, err)
	}
	if _, _, err := ReadVarBytes(enc[:len(enc)-1]); !errors.Is(err, ErrTruncated) {
		t.Fatalf("expected ErrTruncated for short byte slice, got %v", err)
	}

	s := `{"user":{"name":"Alice"}}`
	sEnc := AppendVarString(nil, s)
	sGot, sn, err := ReadVarString(sEnc)
	if err != nil || sn != len(sEnc) || sGot != s {
		t.Fatalf("ReadVarString mismatch: got=%q sn=%d err=%v", sGot, sn, err)
	}
}

func TestSyncFrameRoundTrip(t *testing.T) {
	step1 := EncodeSyncStep1(nil)
	if !bytes.Equal(step1, []byte{0x00, 0x00, 0x01, 0x00}) {
		t.Fatalf("unexpected empty step1 bytes: %x", step1)
	}
	p1, err := ParseMessage(step1)
	if err != nil || p1.Type != MsgSync || p1.SyncSubtype != SyncStep1 || !bytes.Equal(p1.Payload, EmptyStateVector) {
		t.Fatalf("unexpected parsed step1: %+v err=%v", p1, err)
	}

	step2 := EncodeSyncStep2(nil)
	p2, err := ParseMessage(step2)
	if err != nil || p2.Type != MsgSync || p2.SyncSubtype != SyncStep2 || !bytes.Equal(p2.Payload, EmptyYjsUpdate) {
		t.Fatalf("unexpected parsed step2: %+v err=%v", p2, err)
	}
	if !IsEmptyYjsUpdate(p2.Payload) {
		t.Fatal("expected IsEmptyYjsUpdate to return true for empty step2")
	}

	updatePayload := []byte{0x01, 0x02, 0x03, 0x04}
	upd := EncodeSyncUpdate(updatePayload)
	pu, err := ParseMessage(upd)
	if err != nil || pu.Type != MsgSync || pu.SyncSubtype != SyncUpdate || !bytes.Equal(pu.Payload, updatePayload) {
		t.Fatalf("unexpected parsed update: %+v err=%v", pu, err)
	}
	if IsEmptyYjsUpdate(pu.Payload) {
		t.Fatal("expected IsEmptyYjsUpdate to return false for non-empty payload")
	}

	// Trailing bytes must error
	if _, err := ParseMessage(append(upd, 0xff)); !errors.Is(err, ErrInvalidFrame) {
		t.Fatalf("expected ErrInvalidFrame on trailing bytes, got %v", err)
	}
	// Unknown sync subtype must error
	if _, err := ParseMessage([]byte{0x00, 0x09, 0x00}); !errors.Is(err, ErrInvalidFrame) {
		t.Fatalf("expected ErrInvalidFrame on unknown subtype, got %v", err)
	}
}

func TestAwarenessParseAndRemoval(t *testing.T) {
	var raw []byte
	raw = AppendVarUint(raw, 2)
	raw = AppendVarUint(raw, 42)
	raw = AppendVarUint(raw, 7)
	raw = AppendVarString(raw, `{"user":{"name":"Alice"}}`)
	raw = AppendVarUint(raw, 99)
	raw = AppendVarUint(raw, 3)
	raw = AppendVarString(raw, "null")

	entries, err := ParseAwarenessUpdates(raw)
	if err != nil {
		t.Fatalf("ParseAwarenessUpdates failed: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	if entries[0].ClientID != 42 || entries[0].Clock != 7 || entries[0].Removed {
		t.Fatalf("unexpected entry 0: %+v", entries[0])
	}
	if entries[1].ClientID != 99 || entries[1].Clock != 3 || !entries[1].Removed {
		t.Fatalf("unexpected entry 1: %+v", entries[1])
	}

	removalFrame := EncodeAwarenessRemoval([]AwarenessEntry{{ClientID: 42, Clock: 7}})
	parsed, err := ParseMessage(removalFrame)
	if err != nil || parsed.Type != MsgAwareness {
		t.Fatalf("ParseMessage removal failed: %+v err=%v", parsed, err)
	}
	remEntries, err := ParseAwarenessUpdates(parsed.Payload)
	if err != nil || len(remEntries) != 1 {
		t.Fatalf("ParseAwarenessUpdates removal failed: %+v err=%v", remEntries, err)
	}
	if remEntries[0].ClientID != 42 || remEntries[0].Clock != 8 || !remEntries[0].Removed {
		t.Fatalf("expected clock 8 and Removed=true, got %+v", remEntries[0])
	}
}
