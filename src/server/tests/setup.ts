// Unit tests never touch the real database: rate limits and usage counts stay in memory.
import { MemoryRateStore, setRateStore } from "@/server/rate-limit";
import { MemoryUsageStore, setUsageStore } from "@/server/usage";

setRateStore(new MemoryRateStore());
setUsageStore(new MemoryUsageStore());
