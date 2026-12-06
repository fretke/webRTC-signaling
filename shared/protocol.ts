// Hub protocol v1 message types (docs/PROTOCOL.md).
//
// Shared by the hub (Node) and the web UI (Vite). Keep this file types-only, with no runtime
// code, so both sides can `import type` it whatever their module settings are.

export type ProtoVersion = 1;
export type DeviceId = string;
export type CapabilityId = string;
export type ClientId = string;
export type StreamId = string;

// ------------------------------------------------------------------ descriptor (§3, §4)

interface CapabilityBase {
    id: CapabilityId;
    label?: string;
    group?: string;
    /** How long the hub waits for an ack before failing a command. Default 5000. */
    timeout_ms?: number;
}

export interface ActionCapability extends CapabilityBase {
    type: "action";
    /** Ask the user before sending. */
    confirm?: boolean;
}

export interface ToggleCapability extends CapabilityBase {
    type: "toggle";
    writable?: boolean;
}

export interface RangeCapability extends CapabilityBase {
    type: "range";
    min: number;
    max: number;
    step?: number;
    unit?: string;
    writable?: boolean;
}

export interface EnumOption {
    value: string;
    label?: string;
}

export interface EnumCapability extends CapabilityBase {
    type: "enum";
    options: EnumOption[];
    writable?: boolean;
}

export interface Vector2Capability extends CapabilityBase {
    type: "vector2";
    /** The device stops if no command arrives within this time. */
    deadman_ms: number;
    /** How often clients resend the held value. Default 100. */
    rate_ms?: number;
}

export interface ColorCapability extends CapabilityBase {
    type: "color";
    /** Value is "#rrggbb" (sRGB, hex). Devices report it lowercase. */
    writable?: boolean;
}

export type SensorValueType = "number" | "bool" | "string";

export interface SensorCapability extends CapabilityBase {
    type: "sensor";
    value_type: SensorValueType;
    unit?: string;
    precision?: number;
}

export interface VideoCapability extends CapabilityBase {
    type: "video";
    /** v1 only uses "webrtc"; "rtp" / "rtsp" are reserved for a media server (§7.4). */
    transport?: "webrtc" | "rtp" | "rtsp";
    /** The device accepts commands on the stream's "control" data channel (§7.3). */
    control_channel?: boolean;
}

/**
 * Capabilities this protocol version defines. Devices may send other `type`s (forward
 * compatibility): the hub accepts them and clients should render a placeholder, so always keep
 * a `default` branch when switching on `type`.
 */
export type Capability =
    | ActionCapability
    | ToggleCapability
    | RangeCapability
    | EnumCapability
    | ColorCapability
    | Vector2Capability
    | SensorCapability
    | VideoCapability;

export type CapabilityType = Capability["type"];

export interface DeviceDescriptor {
    id: DeviceId;
    name: string;
    model?: string;
    /** What the controller physically is, e.g. "Raspberry Pi 5 Model B Rev 1.0", "ESP32-S3". */
    hardware?: string;
    fw?: string;
    capabilities: Capability[];
}

// ------------------------------------------------------------------ values

export interface Vector2 {
    x: number;
    y: number;
}

export type StateValue = number | boolean | string | Vector2;
export type StateValues = Record<CapabilityId, StateValue>;
export type CommandValue = number | boolean | string | Vector2;

export interface ErrorInfo {
    code: string;
    message?: string;
}

/** Error codes the hub itself produces. Devices may use any other lower_snake_case code. */
export type HubErrorCode =
    | "unknown_device"
    | "offline"
    | "unknown_cap"
    | "not_writable"
    | "not_a_stream"
    | "unknown_stream"
    | "invalid_value"
    | "invalid_message"
    | "unknown_type"
    | "timeout"
    | "unauthorized"
    | "rejected";

export type EventLevel = "info" | "warn" | "error";

// ------------------------------------------------------------------ shared messages

export type SignalData =
    | { type: "offer" | "answer"; sdp: string }
    | { type: "candidate"; candidate: string; sdp_mid?: string };

export interface SignalMessage {
    type: "signal";
    sid: StreamId;
    data: SignalData;
}

export interface StreamCloseMessage {
    type: "stream-close";
    sid: StreamId;
    reason?: string;
}

export interface ErrorMessage {
    type: "error";
    code: HubErrorCode;
    message?: string;
    /** The `id` of the request this error answers, if any. */
    ref?: string;
}

// ------------------------------------------------------------------ device → hub (§5)

export interface HelloMessage {
    type: "hello";
    proto: ProtoVersion;
    token?: string;
    /** Random per power-on; scopes `seq` (§5.5). */
    boot: string;
    device: DeviceDescriptor;
}

export interface DeviceStateMessage {
    type: "state";
    seq: number;
    full?: boolean;
    values: StateValues;
}

export interface DeviceAckMessage {
    type: "ack";
    id: string;
    ok: boolean;
    /** Device state seq right after handling the command. */
    seq?: number;
    error?: ErrorInfo;
}

export interface DeviceEventMessage {
    type: "event";
    level?: EventLevel;
    message: string;
    cap?: CapabilityId;
    code?: string;
}

export type DeviceToHub =
    | HelloMessage
    | DeviceStateMessage
    | DeviceAckMessage
    | DeviceEventMessage
    | SignalMessage
    | StreamCloseMessage;

// ------------------------------------------------------------------ hub → device

export interface DeviceWelcomeMessage {
    type: "welcome";
    proto: ProtoVersion;
    heartbeat_s: number;
    ts: number;
}

export interface HubCommandMessage {
    type: "command";
    /** Absent for fire-and-forget commands (vector2), which are never acked. */
    id?: string;
    /** The client that sent it, or "hub". */
    from: ClientId;
    cap: CapabilityId;
    value?: CommandValue;
    seq?: number;
}

export interface HubStreamOpenMessage {
    type: "stream-open";
    sid: StreamId;
    cap: CapabilityId;
    client: ClientId;
}

export type HubToDevice =
    | DeviceWelcomeMessage
    | HubCommandMessage
    | HubStreamOpenMessage
    | SignalMessage
    | StreamCloseMessage
    | ErrorMessage;

// ------------------------------------------------------------------ client → hub (§6, §7)

export interface ClientCommandMessage {
    type: "command";
    id?: string;
    device_id: DeviceId;
    cap: CapabilityId;
    value?: CommandValue;
    seq?: number;
}

export interface ClientStreamOpenMessage {
    type: "stream-open";
    id: string;
    device_id: DeviceId;
    cap: CapabilityId;
}

export type ClientToHub = ClientCommandMessage | ClientStreamOpenMessage | SignalMessage | StreamCloseMessage;

// ------------------------------------------------------------------ hub → client

export interface ClientWelcomeMessage {
    type: "welcome";
    proto: ProtoVersion;
    client: ClientId;
    heartbeat_s: number;
    ts: number;
}

/** A device as the hub knows it, online or not. */
export interface DeviceView {
    device: DeviceDescriptor;
    online: boolean;
    boot: string | null;
    seq: number;
    state: StateValues;
    last_seen: number | null;
}

export interface DevicesMessage {
    type: "devices";
    devices: DeviceView[];
}

export interface DeviceOnlineMessage extends DeviceView {
    type: "device-online";
    ts: number;
}

export interface DeviceOfflineMessage {
    type: "device-offline";
    device_id: DeviceId;
    ts: number;
}

export interface StateUpdateMessage {
    type: "state";
    device_id: DeviceId;
    boot: string;
    seq: number;
    full: boolean;
    values: StateValues;
    ts: number;
}

export interface DeviceEvent {
    level: EventLevel;
    message: string;
    cap?: CapabilityId;
    code?: string;
    ts: number;
}

export interface EventUpdateMessage extends DeviceEvent {
    type: "event";
    device_id: DeviceId;
}

export interface AckMessage {
    type: "ack";
    id: string;
    ok: boolean;
    seq?: number;
    /** Set on a successful stream-open. */
    sid?: StreamId;
    error?: ErrorInfo;
}

export type HubToClient =
    | ClientWelcomeMessage
    | DevicesMessage
    | DeviceOnlineMessage
    | DeviceOfflineMessage
    | StateUpdateMessage
    | EventUpdateMessage
    | AckMessage
    | SignalMessage
    | StreamCloseMessage
    | ErrorMessage;
