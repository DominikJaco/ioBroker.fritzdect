/** Fields used by the read-only FRITZ!Box overview queries. */
export interface OverviewItem {
    /** Unique device or unit identifier. */
    UID: string;
    /** Device AIN as supplied by the FRITZ!Box. */
    ain?: string;
    /** User-assigned display name. */
    name?: string;
    /** Hardware model. */
    productName?: string;
    /** Connection state reported by the box. */
    isConnected?: boolean;
    /** Start of the current connection state in Unix seconds. */
    lastConnectionTime?: number | null;
    /** True for a group instead of an individual unit. */
    isGroupUnit?: boolean;
    /** Reference to the physical device. */
    deviceUid?: string;
    /** Sensor data provided by the unit. */
    interfaces?: {
        temperatureInterface?: {
            state?: string;
            celsius?: number | null;
            lastInfoTime?: number | null;
        };
    };
}

/** One ioBroker state with optional metadata for writable controls. */
export interface RestField {
    /** Current value. Undefined skips a state update. */
    val: string | number | boolean | null | undefined;
    /** ioBroker data type */
    type: string;
    /** ioBroker role */
    role: string;
    /** Allow a control command */
    write?: boolean;
    /** Initialize once, preserving local duration settings */
    initial?: boolean;
    /** Display unit */
    unit?: string;
    /** Minimum value */
    min?: number;
    /** Maximum value */
    max?: number;
    /** Allowed increment */
    step?: number;
    /** Mode labels */
    states?: Record<number, string>;
}
