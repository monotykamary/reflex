// Exercise the signed bundle through its public HAL interface, without
// installing it or touching the running audio server.
#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CFPlugInCOM.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>

static AudioServerPlugInDriverRef driver;
static int notifications;
static OSStatus changed(AudioServerPlugInHostRef host, AudioObjectID id, UInt32 count,
                        const AudioObjectPropertyAddress *addresses) {
    assert(count == 1 && addresses->mSelector == kAudioStreamPropertyIsActive);
    notifications++;
    return noErr;
}

static UInt32 readProperty(AudioObjectID id, UInt32 key, UInt32 scope, void *result, UInt32 capacity) {
    AudioObjectPropertyAddress address = {key, scope, kAudioObjectPropertyElementMain};
    UInt32 size, written;
    assert((*driver)->HasProperty(driver, id, 0, &address));
    assert(!(*driver)->GetPropertyDataSize(driver, id, 0, &address, 0, NULL, &size));
    assert(size <= capacity);
    assert(!(*driver)->GetPropertyData(driver, id, 0, &address, 0, NULL, capacity, &written, result));
    assert(size == written);
    return written;
}

int main(int argc, char **argv) {
    assert(argc == 2);
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (UInt8 *)argv[1], strlen(argv[1]), true);
    CFPlugInRef plugin = CFPlugInCreate(NULL, url);
    assert(plugin);
    CFArrayRef factories = CFPlugInFindFactoriesForPlugInTypeInPlugIn(kAudioServerPlugInTypeUUID, plugin);
    assert(factories && CFArrayGetCount(factories) == 1);
    IUnknownVTbl **unknown = CFPlugInInstanceCreate(NULL, CFArrayGetValueAtIndex(factories, 0), kAudioServerPlugInTypeUUID);
    assert(unknown);
    assert(!(*unknown)->QueryInterface(unknown, CFUUIDGetUUIDBytes(kAudioServerPlugInDriverInterfaceUUID), (void **)&driver));
    (*unknown)->Release(unknown);
    AudioServerPlugInDriverInterface *api = *driver;
    AudioServerPlugInHostInterface host = {.PropertiesChanged = changed};
    assert(!api->Initialize(driver, &host));
    AudioObjectID device, input, output;
    UInt32 global = kAudioObjectPropertyScopeGlobal;
    readProperty(kAudioObjectPlugInObject, kAudioPlugInPropertyDeviceList, global, &device, sizeof(device));
    CFStringRef name;
    readProperty(device, kAudioObjectPropertyName, global, &name, sizeof(name));
    assert(CFEqual(name, CFSTR("Reflex Microphone")));
    CFRelease(name);
    readProperty(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput, &input, sizeof(input));
    readProperty(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput, &output, sizeof(output));
    assert(input != output);
    AudioStreamBasicDescription format;
    readProperty(input, kAudioStreamPropertyPhysicalFormat, global, &format, sizeof(format));
    assert(format.mSampleRate == 48000 && format.mChannelsPerFrame == 1 && format.mBytesPerFrame == 4);
    assert(!api->StartIO(driver, device, 1));
    assert(!api->StartIO(driver, device, 2));
    Float64 time;
    UInt64 ticks, seed;
    assert(!api->GetZeroTimeStamp(driver, device, 1, &time, &ticks, &seed));
    assert(time >= 0 && ticks && seed);

    // Cross the ring boundary, read from another client, then simulate
    // a full turn with no producer and a restart at the old sample time.
    AudioServerPlugInIOCycleInfo cycle = {0};
    cycle.mOutputTime.mSampleTime = cycle.mInputTime.mSampleTime = 32766;
    float sent[] = {-1, -0.5, 0.125, 0.75};
    float got[4];
    UInt32 write = kAudioServerPlugInIOOperationWriteMix, read = kAudioServerPlugInIOOperationReadInput;
    assert(!api->DoIOOperation(driver, device, output, 1, write, 4, &cycle, sent, NULL));
    assert(!api->DoIOOperation(driver, device, input, 2, read, 4, &cycle, got, NULL));
    assert(!memcmp(sent, got, sizeof(got)));
    AudioObjectPropertyAddress active = {kAudioStreamPropertyIsActive, global, kAudioObjectPropertyElementMain};
    UInt32 enabled = 0;
    assert(!api->SetPropertyData(driver, input, 0, &active, 0, NULL, sizeof(enabled), &enabled));
    assert(!api->DoIOOperation(driver, device, input, 2, read, 4, &cycle, got, NULL));
    for (int i = 0; i < 4; i++) assert(got[i] == 0);
    enabled = 1;
    assert(!api->SetPropertyData(driver, input, 0, &active, 0, NULL, sizeof(enabled), &enabled));
    assert(notifications == 2);
    assert(!api->StopIO(driver, device, 1));
    cycle.mInputTime.mSampleTime += 32768;
    assert(!api->DoIOOperation(driver, device, input, 2, read, 4, &cycle, got, NULL));
    for (int i = 0; i < 4; i++) assert(got[i] == 0);
    assert(!api->StopIO(driver, device, 2));
    assert(!api->StartIO(driver, device, 3));
    cycle.mInputTime.mSampleTime = cycle.mOutputTime.mSampleTime;
    assert(!api->DoIOOperation(driver, device, input, 3, read, 4, &cycle, got, NULL));
    for (int i = 0; i < 4; i++) assert(got[i] == 0);
    assert(!api->StopIO(driver, device, 3));
    api->Release(driver);
    CFRelease(factories);
    CFRelease(plugin);
    CFRelease(url);
    puts("PASS Reflex Microphone discovery, format, loopback, gaps and restart");
}
