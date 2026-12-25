"""Apply after cemu-web.patch in the pinned Cemu checkout."""
from pathlib import Path
root = Path("src/Cafe/HW/Espresso/Recompiler")
backend = root / "BackendWasm/BackendWasm.cpp"
worker = root / "PPCRecompiler.cpp"

def sub(old, new):
    global src
    assert src.count(old) == 1, old
    src = src.replace(old, new)

src = backend.read_text()
sub("struct WasmJitModule\n", """#include <cstdlib>
// Serialized by s_batchMutex. Keep a process-lifetime budget across epochs.
static std::atomic<uint32> pcStop{0}, pcRejected{0};
static std::atomic<uint64> pcCompileUs{0};
static uint32 pcLimit(const char* key, uint32 fallback, uint32 maximum)
{
    const char* value = std::getenv(key);
    if (!value) return fallback;
    unsigned long n = std::strtoul(value, nullptr, 10);
    return n && n <= maximum ? (uint32)n : fallback;
}
static uint32 pcModules(){ static const auto n = pcLimit("CEMU_JIT_MODULES",150,200); return n; }
static uint32 pcBytes(){ static const auto n = pcLimit("CEMU_JIT_KB",7168,9216); return n*1024; }
uint32 PcHot(){ static const auto n = pcLimit("CEMU_JIT_HOT",16,255); return n; }
bool PcStopped(){ return pcStop.load(std::memory_order_relaxed) != 0; }
void PcReport(){
    printf("[Cemu] jit budget: %u %u %u %u %u %llu\\n",pcModules(),pcBytes(),PcHot(),
        (unsigned)pcStop.load(),(unsigned)pcRejected.load(),(unsigned long long)pcCompileUs.load());
}

struct WasmJitModule
""")
sub("kBatchMaxBytes = 8 * 1024 * 1024", "kBatchMaxBytes = 256 * 1024")
sub("const uint32 modId = s_nextModId++;", """// Stop before creating a JS module. Unloaded slots fall back via WasmJit_Load.
    if (PcStopped() || s_statModules.load() >= pcModules() ||
        mod.b.size() + s_statBytes.load() > pcBytes())
    {
        pcStop.store(s_statModules.load() >= pcModules() ? 1 : 2);
        pcRejected += numBodies;
        b = WasmBatch();
        return false;
    }
    const double pcStart = emscripten_get_now();
    const uint32 modId = s_nextModId++;""")
sub("if (compileRes == 0)", """pcCompileUs += (uint64)((emscripten_get_now()-pcStart)*1000);
    if (compileRes == 0)""")
sub("s_statFuncs++;", "")
sub("s_statBytes += modSize;", """s_statBytes += modSize;
    if (compileRes) s_statFuncs += numBodies;
    if (s_statModules.load() >= pcModules()) pcStop.store(1);
    else if (s_statBytes.load() >= pcBytes()) pcStop.store(2);""")
backend.write_text(src)

src = worker.read_text()
key = "void PPCRecompiler_visitAddressNoBlock(uint32 enterAddress)\n{"
sub(key, """extern bool PcStopped();
extern uint32 PcHot();
""" + key + """
    if (PcStopped()) return;""")
sub("// add to recompilation queue and flag as visited", """// Fixed storage protected by recompilerSpinlock. Collisions reset heat.
    struct Heat { uint32 address, hits; };
    static Heat table[65536]{};
    auto& h = table[((enterAddress >> 2)*2654435761u) >> 16];
    if (h.address != enterAddress) h = {enterAddress, 0};
    if (++h.hits < PcHot() || s_ppcRecompilerState.targetQueue.size() >= 512 || PcStopped())
    {
        s_ppcRecompilerState.recompilerSpinlock.unlock();
        return;
    }
    h.hits = 0;
    // add to recompilation queue and flag as visited""")
sub("PPCRecompiler_recompileAtAddress(enterAddress);\n\t\t\tcompiledThisRound++;",
    "if (PcStopped()) continue;\n\t\t\tPPCRecompiler_recompileAtAddress(enterAddress);\n\t\t\tcompiledThisRound++;")
sub("if (curEpoch != hotInitEpoch)", """// Mobile uses only heat-filtered Tier 1. Avoid the speculative multi-hop rebuild.
        continue;
        if (curEpoch != hotInitEpoch)""")
worker.write_text(src)

# The sparse web table uses null as the unvisited sentinel. Empty reads must
# never fault in a page, including interpreter probes after the JIT cap.
header = root / "PPCRecompiler.h"
src = header.read_text()
sub("use 4MB blocks allocated on first access", "use 4 KiB pages allocated on first write")
sub("static constexpr uint32 kBlockShift = 20; // 1M entries per block (4MB of PPC code)", """static constexpr uint32 kBlockShift = 10;
    static constexpr uint32 kByteShift = kBlockShift + 2;
    static constexpr uint32 kSlotMask = (1u << kBlockShift) - 1;
    static_assert(sizeof(PPCREC_JUMP_ENTRY) == 4);
    PPCREC_JUMP_ENTRY lookup(size_t idx) const
    {
        size_t b = idx >> kBlockShift;
        if (b >= kNumBlocks) return nullptr;
        auto* p = blocks[b].load(std::memory_order_acquire);
        return p ? p[idx & kSlotMask] : nullptr;
    }""")
header.write_text(src)

def replace_exact(old, new, count):
    global src
    assert src.count(old) == count, (old, src.count(old))
    src = src.replace(old, new)

src = backend.read_text()
replace_exact("i32c(22);", "i32c(PPCRecWebJumpTable::kByteShift);", 3)
replace_exact("i32cu(0x3FFFFC);", "i32cu(PPCRecWebJumpTable::kSlotMask << 2);", 3)
replace_exact("blocks[targetIp >> 22]", "blocks[targetIp >> PPCRecWebJumpTable::kByteShift]", 2)
replace_exact("(targetIp >> 2) & 0xFFFFFu", "(targetIp >> 2) & PPCRecWebJumpTable::kSlotMask", 3)
replace_exact("blocks[ip >> 22][(ip >> 2) & 0xFFFFF]", "page + slot, shared with PPCRecWebJumpTable", 3)
for addr in ("ip", "addr"):
    sub(f"ppcRecompilerDirectJumpTable[{addr} / 4]", f"ppcRecompilerDirectJumpTable.lookup({addr} / 4)")
sub("void PcReport(){", """extern std::atomic<uint32> pcJumpPages;
void PcReport(){""")
sub(r'%u %llu\n",pcModules()', r'%u %llu pages: %u\n",pcModules()')
sub("(unsigned long long)pcCompileUs.load());","(unsigned long long)pcCompileUs.load(),(unsigned)pcJumpPages.load());")
backend.write_text(src)

src = worker.read_text()
sub("extern bool PcStopped();","std::atomic<uint32> pcJumpPages{0};\nextern bool PcStopped();")
sub("blocks[b].store(p, std::memory_order_release);", """if (p) ++pcJumpPages;
        blocks[b].store(p, std::memory_order_release);""")
# Skip the native VM pre-touch. MemMapperWeb already zeroes the root, and
# AllocBlock uses calloc. Native 4 MiB reservation spans are not contiguous here.
a = src.index("void PPCRecompiler_reserveLookupTableBlock(")
b = src.index("bool PPCRecompiler_findFuncRanges(",a)
src = src[:a] + """void PPCRecompiler_reserveLookupTableBlock(uint32) {}
void PPCRecompiler_allocateRange(uint32, uint32) {}

""" + src[b:]
a = src.index("uint32 numBlocks = PPCRecompiler_GetNumAddressSpaceBlocks();")
b = src.index("s_ppcRecompilerState.recompilerEnableCount = 0;",a)
src = src[:a] + """if (ppcRecompilerInstanceData)
    {
        for (auto& page : ppcRecompilerInstanceData->ppcRecompilerDirectJumpTable.blocks)
            free(page.exchange(nullptr));
        pcJumpPages.store(0);
    }
    """ + src[b:]
import re
src, n = re.subn(r'ppcRecompilerDirectJumpTable\[([^\n;]+? / 4)\](?!\s*=[^=])',
                 r'ppcRecompilerDirectJumpTable.lookup(\1)',src)
assert n >= 10
worker.write_text(src)
# Service the bounded compiler on the existing web stats thread. No additional
# pthread, worker-side copy of the runtime, or JIT work during the load gate.
src = worker.read_text()
sub("extern bool PcStopped();", """extern bool PcStopped();
static std::atomic_bool pcActive{false};
static std::mutex pcServiceMutex;
bool PcActivate(){
    std::lock_guard lock(pcServiceMutex);
    if (!s_ppcRecompilerState.initialized || s_ppcRecompilerState.workerThreadStopSignal) return false;
    if (!pcActive.load(std::memory_order_relaxed) && getenv("CEMU_JIT_RACE_FOCUS"))
    {
        // Match the profiled MK8 recorder routine before using its guest entry address.
        constexpr uint32 entry = 0x0266bed0;
        constexpr uint32 signature = 0x0266bf1c;
        uint32 hash = 2166136261u;
        if (memory_isAddressRangeAccessible(entry, signature + 16 - entry))
        {
            for (uint32 addr = signature; addr < signature + 16; addr += 4)
                hash = (hash ^ memory_readU32(addr)) * 16777619u;
        }
        const bool matched = hash == 0xa73d901eu;
        if (matched)
        {
            auto& jumpTable = ppcRecompilerInstanceData->ppcRecompilerDirectJumpTable;
            s_ppcRecompilerState.recompilerSpinlock.lock();
            if (jumpTable.lookup(entry / 4) == PPCRecompiler_leaveRecompilerCode_unvisited)
            {
                jumpTable[entry / 4] = PPCRecompiler_leaveRecompilerCode_visited;
                s_ppcRecompilerState.targetQueue.emplace(entry);
            }
            s_ppcRecompilerState.recompilerSpinlock.unlock();
        }
        printf("[Cemu] jit focus: %u\\n", matched ? 1u : 0u);
    }
    pcActive.store(true, std::memory_order_release);
    return true;
}""")
sub("if (PcStopped()) return;", "if (!pcActive.load(std::memory_order_relaxed) || PcStopped()) return;")
replace_exact("if (s_ppcRecompilerState.recompilerEnableCount <= 0)",
              "if (!pcActive.load(std::memory_order_relaxed) || s_ppcRecompilerState.recompilerEnableCount <= 0)", 3)
sub("s_ppcRecompilerState.invalidationRanges.emplace_back(startAddr, endAddr-startAddr);",
    "if (pcActive.load() && !PcStopped()) s_ppcRecompilerState.invalidationRanges.emplace_back(startAddr, endAddr-startAddr);")
a = src.index("void PPCRecompiler_thread()")
b = src.index("#define PPC_REC_ALLOC_BLOCK_SIZE",a)
body = src[src.index("uint32 compiledThisRound = 0;",a):src.index("// Zero-overhead timeslice PC sampling",a)]
assert body.count("while (true)") == 1
body = body.replace("while (true)", """const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(2);
        while (compiledThisRound < 8 && std::chrono::steady_clock::now() < deadline)""")
src = src[:a] + """void PcPump()
{
    std::lock_guard lock(pcServiceMutex);
    if (!pcActive.load() || PcStopped() || s_ppcRecompilerState.workerThreadStopSignal) return;
    static uint32 pendingFlushTicks = 0, activeFlushTicks = 0;
    """ + body + """
#endif
}

""" + src[b:]
sub("s_ppcRecompilerState.workerThread = std::thread(PPCRecompiler_thread);",
    'pcActive.store(getenv("CEMU_JIT_GATE") == nullptr);')
sub("s_ppcRecompilerState.workerThreadStopSignal = true;", """std::lock_guard lock(pcServiceMutex);
    pcActive.store(false);
    s_ppcRecompilerState.workerThreadStopSignal = true;""")
worker.write_text(src)
