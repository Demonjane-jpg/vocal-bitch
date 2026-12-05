#pragma once

#include <cstdio>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <io.h>
#include <share.h>
#else
#include <unistd.h>
#endif

namespace vb {

struct FileCloser {
    void operator()(std::FILE* fp) const noexcept {
        if (fp) {
            std::fclose(fp);
        }
    }
};

using UniqueFile = std::unique_ptr<std::FILE, FileCloser>;

#ifdef _WIN32
inline std::wstring utf8ToWide(const std::string& utf8) {
    if (utf8.empty()) return {};
    const int needed = MultiByteToWideChar(
        CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
    if (needed > 0) {
        std::wstring out(static_cast<size_t>(needed), L'\0');
        MultiByteToWideChar(
            CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), static_cast<int>(utf8.size()), out.data(), needed);
        return out;
    }
    // Fallback for legacy ANSI callers if invalid UTF-8 bytes ever arrive
    const int acpNeeded = MultiByteToWideChar(
        CP_ACP, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
    if (acpNeeded <= 0) return {};
    std::wstring out(static_cast<size_t>(acpNeeded), L'\0');
    MultiByteToWideChar(CP_ACP, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), acpNeeded);
    return out;
}

inline std::string wideToUtf8(const std::wstring& wide) {
    if (wide.empty()) return {};
    const int needed = WideCharToMultiByte(
        CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
    if (needed <= 0) return {};
    std::string out(static_cast<size_t>(needed), '\0');
    WideCharToMultiByte(
        CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), needed, nullptr, nullptr);
    return out;
}

inline std::filesystem::path pathFromUtf8(const std::string& utf8) {
    return std::filesystem::path(utf8ToWide(utf8));
}

inline std::string pathToUtf8(const std::filesystem::path& p) {
    return wideToUtf8(p.wstring());
}

inline std::FILE* openFileUtf8(const std::string& utf8Path, const char* mode, bool shareWrite = false) {
    if (utf8Path.empty() || !mode) return nullptr;
    const std::wstring wPath = utf8ToWide(utf8Path);
    if (wPath.empty()) return nullptr;
    std::wstring wMode;
    for (const char* p = mode; *p; ++p) {
        wMode.push_back(static_cast<wchar_t>(static_cast<unsigned char>(*p)));
    }
    if (shareWrite) {
        return _wfsopen(wPath.c_str(), wMode.c_str(), _SH_DENYNO);
    }
    return _wfsopen(wPath.c_str(), wMode.c_str(), _SH_DENYWR);
}

inline bool seekFile64(std::FILE* fp, int64_t offset, int origin) noexcept {
    return fp != nullptr && _fseeki64(fp, static_cast<__int64>(offset), origin) == 0;
}

inline int64_t tellFile64(std::FILE* fp) noexcept {
    if (!fp) return -1;
    return static_cast<int64_t>(_ftelli64(fp));
}

inline bool flushFileToDisk(std::FILE* fp) noexcept {
    if (!fp) return false;
    if (std::fflush(fp) != 0) return false;
    const int fd = _fileno(fp);
    if (fd < 0) return false;
    return _commit(fd) == 0;
}
#else
inline std::filesystem::path pathFromUtf8(const std::string& utf8) {
    return std::filesystem::path(utf8);
}

inline std::string pathToUtf8(const std::filesystem::path& p) {
    return p.string();
}

inline std::FILE* openFileUtf8(const std::string& utf8Path, const char* mode, bool /*shareWrite*/ = false) {
    if (utf8Path.empty() || !mode) return nullptr;
    return std::fopen(utf8Path.c_str(), mode);
}

inline bool seekFile64(std::FILE* fp, int64_t offset, int origin) noexcept {
    return fp != nullptr && fseeko(fp, static_cast<off_t>(offset), origin) == 0;
}

inline int64_t tellFile64(std::FILE* fp) noexcept {
    if (!fp) return -1;
    return static_cast<int64_t>(ftello(fp));
}

inline bool flushFileToDisk(std::FILE* fp) noexcept {
    if (!fp) return false;
    if (std::fflush(fp) != 0) return false;
    const int fd = fileno(fp);
    if (fd < 0) return false;
    return fsync(fd) == 0;
}
#endif

} // namespace vb
