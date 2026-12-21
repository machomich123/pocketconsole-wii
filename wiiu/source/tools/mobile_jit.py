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
