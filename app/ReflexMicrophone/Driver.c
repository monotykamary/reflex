// Fixed-format Core Audio loopback. voxl plays into the output stream and
// meeting apps record the same samples from the input on a common clock.
#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CFPlugInCOM.h>
#include <mach/mach_time.h>
#include <pthread.h>
#include <stdatomic.h>
#include <string.h>

typedef AudioServerPlugInDriverRef Driver;
typedef const AudioObjectPropertyAddress *Address;
typedef const AudioServerPlugInClientInfo *Client;
typedef const AudioServerPlugInIOCycleInfo *Cycle;

enum { Plugin = kAudioObjectPlugInObject, Device, Input, Output };
enum { Rate = 48000, Period = 512, Capacity = 32768 };
#define DEVICE_UID CFSTR("dev.reflex.app.microphone.device")

static AudioServerPlugInDriverInterface api;
static AudioServerPlugInDriverInterface *interface = &api;
static _Atomic UInt32 references;
static _Atomic UInt32 clients;
static _Atomic bool active[] = {true, true};
static pthread_mutex_t lifecycle = PTHREAD_MUTEX_INITIALIZER;
static AudioServerPlugInHostRef server;
static double ticksPerFrame;
static _Atomic UInt64 origin;

// A slot stores the sample time and signed 16-bit PCM (voxl's source
// precision) together. Missing writes, gaps and old turns read as silence.
// No locks, allocation or interprocess communication on the audio thread.
_Static_assert(ATOMIC_LLONG_LOCK_FREE == 2, "Requires lock-free 64-bit slots");
static _Atomic uint64_t ring[Capacity];

static ULONG retain(void *driver) { return ++references; }
static ULONG release(void *driver) { return --references; }

static HRESULT query(void *driver, REFIID uuid, LPVOID *result) {
    if (!result) return E_POINTER;
    CFUUIDRef id = CFUUIDCreateFromUUIDBytes(NULL, uuid);
    bool ok = CFEqual(id, IUnknownUUID) || CFEqual(id, kAudioServerPlugInDriverInterfaceUUID);
    CFRelease(id);
    *result = ok ? &interface : NULL;
    if (!ok) return E_NOINTERFACE;
    retain(driver);
    return S_OK;
}

void *ReflexMicrophoneFactory(CFAllocatorRef allocator, CFUUIDRef type) {
    if (!CFEqual(type, kAudioServerPlugInTypeUUID)) return NULL;
    retain(&interface);
    return &interface;
}

static OSStatus initialize(Driver driver, AudioServerPlugInHostRef host) {
    server = host;
    mach_timebase_info_data_t base;
    mach_timebase_info(&base);
    ticksPerFrame = (1e9 / Rate) * base.denom / base.numer;
    origin = mach_absolute_time();
    return noErr;
}

static OSStatus create(Driver d, CFDictionaryRef description, Client client, AudioObjectID *id) {
    return kAudioHardwareUnsupportedOperationError;
}
static OSStatus destroy(Driver d, AudioObjectID id) { return kAudioHardwareUnsupportedOperationError; }
static OSStatus clientChange(Driver d, AudioObjectID id, Client client) {
    return id == Device ? noErr : kAudioHardwareBadDeviceError;
}
static OSStatus configure(Driver d, AudioObjectID id, UInt64 action, void *info) {
    return kAudioHardwareUnsupportedOperationError;
}

static const AudioStreamRangedDescription format = {
    .mFormat = {
        .mSampleRate = Rate, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagsNativeFloatPacked,
        .mBytesPerPacket = 4, .mFramesPerPacket = 1, .mBytesPerFrame = 4,
        .mChannelsPerFrame = 1, .mBitsPerChannel = 32,
    },
    .mSampleRateRange = { Rate, Rate },
};

// Use one property table for existence, size and value queries.
static OSStatus property(AudioObjectID id, Address addr, UInt32 qsize, const void *qualifier,
                         UInt32 capacity, UInt32 *size, void *data) {
    if (id < Plugin || id > Output) return kAudioHardwareBadObjectError;
    if (!addr || !size) return kAudioHardwareIllegalOperationError;
    const UInt32 scope = addr->mScope;
    const UInt32 key = addr->mSelector;
    const UInt32 classes[] = {0, kAudioPlugInClassID, kAudioDeviceClassID, kAudioStreamClassID, kAudioStreamClassID};
    const AudioObjectID streams[] = {Input, Output};
    #define VALUE(type, expr) do { \
        type value = (expr); \
        if (data && capacity < sizeof(value)) return kAudioHardwareBadPropertySizeError; \
        *size = sizeof(value); \
        if (data) memcpy(data, &value, *size); \
        return noErr; \
    } while (0)
    #define NUMBER(x) VALUE(UInt32, x)
    #define STRING(x) VALUE(CFStringRef, x)
    *size = 0;
    switch (key) {
        case kAudioObjectPropertyBaseClass: NUMBER(kAudioObjectClassID);
        case kAudioObjectPropertyClass: NUMBER(classes[id]);
        case kAudioObjectPropertyOwner: NUMBER(id == Plugin ? kAudioObjectUnknown : id == Device ? Plugin : Device);
        case kAudioObjectPropertyName: STRING(CFSTR("Reflex Microphone"));
        case kAudioObjectPropertyManufacturer: STRING(CFSTR("Reflex"));
        case kAudioObjectPropertyOwnedObjects:
            if (id == Plugin) NUMBER(Device);
            if (id != Device) return noErr;
            break;
    }
    if (id == Plugin) {
        switch (key) {
            case kAudioPlugInPropertyBundleID: STRING(CFSTR("dev.reflex.app.microphone"));
            case kAudioPlugInPropertyResourceBundle: STRING(CFSTR(""));
            case kAudioPlugInPropertyDeviceList: NUMBER(Device);
            case kAudioPlugInPropertyTranslateUIDToDevice: {
                if (!data) NUMBER(kAudioObjectUnknown);
                if (!qualifier || qsize != sizeof(CFStringRef)) return kAudioHardwareBadPropertySizeError;
                CFStringRef uid = *(CFStringRef const *)qualifier;
                NUMBER(uid && CFEqual(uid, DEVICE_UID) ? Device : kAudioObjectUnknown);
            }
        }
    } else if (id == Device) {
        switch (key) {
            case kAudioObjectPropertyOwnedObjects:
            case kAudioDevicePropertyStreams: {
                UInt32 count = scope == kAudioObjectPropertyScopeGlobal ? 2 : 1;
                if (data && count > capacity / sizeof(AudioObjectID)) count = capacity / sizeof(AudioObjectID);
                *size = count * sizeof(AudioObjectID);
                if (data) memcpy(data, streams + (scope == kAudioObjectPropertyScopeOutput), *size);
                return noErr;
            }
            case kAudioDevicePropertyDeviceUID: STRING(DEVICE_UID);
            case kAudioDevicePropertyModelUID: STRING(CFSTR("dev.reflex.app.microphone.model"));
            case kAudioDevicePropertyTransportType: NUMBER(kAudioDeviceTransportTypeVirtual);
            case kAudioDevicePropertyRelatedDevices: NUMBER(Device);
            case kAudioDevicePropertyDeviceIsRunning: NUMBER(clients != 0);
            case kAudioDevicePropertyDeviceIsAlive:
            case kAudioDevicePropertyClockIsStable: NUMBER(1);
            case kAudioDevicePropertyDeviceCanBeDefaultDevice: NUMBER(scope == kAudioObjectPropertyScopeInput);
            case kAudioDevicePropertyDeviceCanBeDefaultSystemDevice:
            case kAudioDevicePropertyClockDomain:
            case kAudioDevicePropertyIsHidden:
            case kAudioDevicePropertyLatency:
            case kAudioDevicePropertySafetyOffset: NUMBER(0);
            case kAudioObjectPropertyControlList: return noErr;
            case kAudioDevicePropertyNominalSampleRate: VALUE(Float64, Rate);
            case kAudioDevicePropertyAvailableNominalSampleRates: VALUE(AudioValueRange, format.mSampleRateRange);
            case kAudioDevicePropertyZeroTimeStampPeriod: NUMBER(Period);
            case kAudioDevicePropertyClockAlgorithm: NUMBER(kAudioDeviceClockAlgorithmRaw);
        }
    } else {
        switch (key) {
            case kAudioStreamPropertyIsActive: NUMBER(active[id - Input]);
            case kAudioStreamPropertyDirection: NUMBER(id == Input);
            case kAudioStreamPropertyTerminalType: NUMBER(id == Input ? kAudioStreamTerminalTypeMicrophone : kAudioStreamTerminalTypeLine);
            case kAudioStreamPropertyStartingChannel: NUMBER(1);
            case kAudioStreamPropertyLatency: NUMBER(0);
            case kAudioStreamPropertyVirtualFormat:
            case kAudioStreamPropertyPhysicalFormat: VALUE(AudioStreamBasicDescription, format.mFormat);
            case kAudioStreamPropertyAvailableVirtualFormats:
            case kAudioStreamPropertyAvailablePhysicalFormats: VALUE(AudioStreamRangedDescription, format);
        }
    }
    #undef NUMBER
    #undef STRING
    #undef VALUE
    return kAudioHardwareUnknownPropertyError;
}

static OSStatus getSize(Driver d, AudioObjectID id, pid_t pid, Address a, UInt32 n, const void *q, UInt32 *size) {
    return property(id, a, n, q, 0, size, NULL);
}
static OSStatus get(Driver d, AudioObjectID id, pid_t pid, Address a, UInt32 n, const void *q,
                    UInt32 capacity, UInt32 *size, void *data) {
    return property(id, a, n, q, capacity, size, data);
}
static Boolean has(Driver d, AudioObjectID id, pid_t pid, Address a) {
    UInt32 size;
    return getSize(d, id, pid, a, 0, NULL, &size) == noErr;
}
static OSStatus settable(Driver d, AudioObjectID id, pid_t pid, Address a, Boolean *result) {
    if (!has(d, id, pid, a)) return kAudioHardwareUnknownPropertyError;
    *result = a->mSelector == kAudioStreamPropertyIsActive;
    return noErr;
}
static OSStatus set(Driver d, AudioObjectID id, pid_t pid, Address a, UInt32 n, const void *q,
                    UInt32 size, const void *data) {
    Boolean writable;
    OSStatus status = settable(d, id, pid, a, &writable);
    if (status) return status;
    if (!writable) return kAudioHardwareUnsupportedOperationError;
    if (!data || size != sizeof(UInt32)) return kAudioHardwareBadPropertySizeError;
    bool enabled = *(const UInt32 *)data != 0;
    if (atomic_exchange(&active[id - Input], enabled) != enabled)
        server->PropertiesChanged(server, id, 1, a);
    return noErr;
}

static OSStatus start(Driver d, AudioObjectID id, UInt32 client) {
    if (id != Device) return kAudioHardwareBadDeviceError;
    pthread_mutex_lock(&lifecycle);
    if (!clients) {
        for (int i = 0; i < Capacity; ++i) atomic_store_explicit(&ring[i], 0, memory_order_relaxed);
        origin = mach_absolute_time();
    }
    ++clients;
    pthread_mutex_unlock(&lifecycle);
    return noErr;
}
static OSStatus stop(Driver d, AudioObjectID id, UInt32 client) {
    if (id != Device) return kAudioHardwareBadDeviceError;
    pthread_mutex_lock(&lifecycle);
    OSStatus status = clients ? noErr : kAudioHardwareIllegalOperationError;
    if (clients) --clients;
    pthread_mutex_unlock(&lifecycle);
    return status;
}
static OSStatus timestamp(Driver d, AudioObjectID id, UInt32 client, Float64 *sample, UInt64 *host, UInt64 *seed) {
    UInt64 base = origin;
    UInt64 periods = (mach_absolute_time() - base) / (ticksPerFrame * Period);
    *sample = periods * Period;
    *host = base + (UInt64)(*sample * ticksPerFrame);
    *seed = base;
    return noErr;
}
static OSStatus willDo(Driver d, AudioObjectID id, UInt32 client, UInt32 op, Boolean *will, Boolean *inPlace) {
    *will = op == kAudioServerPlugInIOOperationReadInput || op == kAudioServerPlugInIOOperationWriteMix;
    *inPlace = true;
    return noErr;
}
static OSStatus boundary(Driver d, AudioObjectID id, UInt32 client, UInt32 op, UInt32 count, Cycle cycle) {
    return noErr;
}
static OSStatus process(Driver d, AudioObjectID id, AudioObjectID stream, UInt32 client, UInt32 op,
                        UInt32 count, Cycle cycle, void *buffer, void *secondary) {
    if (id != Device || !cycle || !buffer) return kAudioHardwareIllegalOperationError;
    float *samples = buffer;
    if (stream == Output && op == kAudioServerPlugInIOOperationWriteMix) {
        uint64_t frame = (int64_t)cycle->mOutputTime.mSampleTime;
        bool enabled = active[1];
        for (UInt32 i = 0; i < count; ++i, ++frame) {
            float v = enabled ? samples[i] : 0;
            int16_t pcm = 0;
            if (v >= 1) pcm = INT16_MAX;
            else if (v <= -1) pcm = INT16_MIN;
            else if (v == v) pcm = (int16_t)(v * 32768); // NaN stays silent.
            atomic_store_explicit(&ring[frame % Capacity], (frame << 16) | (uint16_t)pcm, memory_order_relaxed);
        }
    } else if (stream == Input && op == kAudioServerPlugInIOOperationReadInput) {
        uint64_t frame = (int64_t)cycle->mInputTime.mSampleTime;
        bool enabled = active[0];
        for (UInt32 i = 0; i < count; ++i, ++frame) {
            uint64_t slot = atomic_load_explicit(&ring[frame % Capacity], memory_order_relaxed);
            samples[i] = enabled && (slot >> 16) == (frame & 0xffffffffffffULL) ? (int16_t)slot / 32768.f : 0;
        }
    } else return kAudioHardwareUnsupportedOperationError;
    return noErr;
}

static AudioServerPlugInDriverInterface api = {
    .QueryInterface = query, .AddRef = retain, .Release = release, .Initialize = initialize,
    .CreateDevice = create, .DestroyDevice = destroy,
    .AddDeviceClient = clientChange, .RemoveDeviceClient = clientChange,
    .PerformDeviceConfigurationChange = configure, .AbortDeviceConfigurationChange = configure,
    .HasProperty = has, .IsPropertySettable = settable, .GetPropertyDataSize = getSize,
    .GetPropertyData = get, .SetPropertyData = set, .StartIO = start, .StopIO = stop,
    .GetZeroTimeStamp = timestamp, .WillDoIOOperation = willDo,
    .BeginIOOperation = boundary, .DoIOOperation = process, .EndIOOperation = boundary,
};
