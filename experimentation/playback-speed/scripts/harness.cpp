// Drives react-native-audio-api's own WsolaTimeStretcher the way AudioBufferBaseSourceNode does:
// per 128-frame render quantum, ceil(rate*128) input frames in, 128 frames out. Reads/writes raw float32 mono.
#include <audioapi/dsp/WsolaTimeStretcher.h>
#include <audioapi/utils/AudioBuffer.hpp>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
using namespace audioapi;
int main(int argc, char** argv) {
  float rate = std::atof(argv[3]); const float sr = 24000; const int Q = 128;
  FILE* f = std::fopen(argv[1], "rb"); std::vector<float> in; float x; while (std::fread(&x, 4, 1, f) == 1) in.push_back(x); std::fclose(f);
  WsolaTimeStretcher w; w.configure(1, sr);
  std::vector<float> out; size_t pos = 0;
  const size_t tail = WsolaTimeStretcher::latencyTailFrames(sr);
  size_t silentFed = 0;
  while (true) {
    int need = std::max(1, (int)std::ceil(rate * Q));
    DSPAudioBuffer ib(need, 1, sr), ob(Q, 1, sr);
    float* ip = ib.getChannel(0)->begin();
    for (int i = 0; i < need; i++) ip[i] = pos + i < in.size() ? in[pos + i] : 0.f;
    if (pos >= in.size()) silentFed += need;
    pos += need;
    w.process(ib, need, ob, Q, rate, 1.0f);
    float* op = ob.getChannel(0)->begin();
    out.insert(out.end(), op, op + Q);
    if (pos >= in.size() && silentFed > tail) break;
  }
  FILE* g = std::fopen(argv[2], "wb"); std::fwrite(out.data(), 4, out.size(), g); std::fclose(g);
  std::printf("in %.3fs out %.3fs ratio %.4f\n", in.size() / sr, out.size() / sr, (double)in.size() / out.size());
}
