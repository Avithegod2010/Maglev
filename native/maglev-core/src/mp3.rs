//! MP3 encoding for "save sound as MP3".
//!
//! Android can decode MP3 but ships no encoder, so this wraps LAME (`mp3lame-sys`, LGPL-2.0-or-later, built from its
//! C source into this library). Kotlin decodes the downloaded sound to PCM with `MediaCodec` and hands it over in
//! small chunks; each chunk is encoded and written at once, so memory stays the size of one chunk however long the
//! track is. There is no engine state and no JSON here: an encoder is a handle (see `jni.rs`).
//!
//! The file layout is the usual one: an ID3v2 tag (title, artist, cover) first, then the MP3 frames. LAME leaves an
//! empty first frame for its Xing/Info header (frame count and seek table, which players need to show the right length
//! of a variable-bit-rate file); `finish` writes the real header over it.
//!
//! LAME API: <https://github.com/DoumanAsh/mp3lame-sys> (bindings), `lame.h` and `id3tag.c` in its `lame-4.0` folder.

use std::ffi::CString;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::os::raw::{c_int, c_uchar};
use std::path::Path;

use mp3lame_sys as lame;

/// The longest cover LAME takes (`LAME_MAXALBUMART` in `lame.h`). Kotlin shrinks a bigger picture first; a picture over
/// this is dropped here so the tag never fails the whole conversion.
pub const MAX_COVER_BYTES: usize = 128 * 1024;

/// Frames (samples per channel) handed to LAME in one call. Bounds the scratch buffer.
const CHUNK_FRAMES: usize = 8192;

/// Room for the Xing/Info frame and the last flush. A frame is at most 1441 bytes; LAME documents 7200 for a flush.
const FLUSH_BYTES: usize = 7200;

/// `-V2`: about 190 kbps, transparent for music. The "Normal" quality.
const VBR_QUALITY: f32 = 2.0;

/// LAME's own speed and quality dial: 0 best and slowest, 9 worst. 4 is a notch above its default (5) and still
/// runs many times faster than real time on a phone.
const ENCODER_QUALITY: c_int = 4;

/// Bitrates MPEG audio layer III allows (MPEG-1; the lower rates belong to 16 and 24 kHz files, which sound sites
/// do not serve). `0` means variable bit rate at the "Normal" quality.
const ALLOWED_KBPS: [u32; 14] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256];

/// True for a bitrate this module can encode: `0` (variable) or one of MPEG-1 layer III's constant rates.
pub fn kbps_allowed(kbps: u32) -> bool {
    ALLOWED_KBPS.contains(&kbps)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mp3Error {
    /// A setting LAME or this module does not accept (rate, channels, bitrate).
    Config,
    /// The file could not be written.
    Io,
    /// LAME reported an error while encoding.
    Encode,
}

/// What an encoder is built from.
#[derive(Debug, Clone, Default)]
pub struct Mp3Spec {
    pub sample_rate: u32,
    /// 1 or 2.
    pub channels: u32,
    /// Constant bitrate in kbps, or `0` for variable bit rate at about 190 kbps.
    pub kbps: u32,
    pub title: String,
    pub artist: String,
    /// A JPEG (or PNG) picture, empty for none.
    pub cover: Vec<u8>,
}

impl Mp3Spec {
    pub fn validate(&self) -> Result<(), Mp3Error> {
        let rate_ok = (8_000..=48_000).contains(&self.sample_rate);
        let channels_ok = self.channels == 1 || self.channels == 2;
        if rate_ok && channels_ok && kbps_allowed(self.kbps) {
            Ok(())
        } else {
            Err(Mp3Error::Config)
        }
    }
}

/// The worst-case MP3 bytes for `frames` input frames, from `lame.h` (`1.25 * samples + 7200`).
pub fn out_buffer_len(frames: usize) -> usize {
    frames + frames / 4 + FLUSH_BYTES
}

/// One MP3 file being written. Not shared between threads while in use (the JNI layer holds a lock per handle).
pub struct Mp3Encoder {
    gfp: lame::lame_t,
    out: BufWriter<File>,
    channels: usize,
    /// Where the MP3 frames start, after the ID3v2 tag. The Xing/Info frame is written here at the end.
    audio_start: u64,
    scratch: Vec<c_uchar>,
}

// LAME keeps its state in the handle and touches no thread-local data, so moving the handle between threads is fine.
unsafe impl Send for Mp3Encoder {}

impl Drop for Mp3Encoder {
    fn drop(&mut self) {
        // SAFETY: `gfp` came from `lame_init` and is closed exactly once, here.
        unsafe {
            lame::lame_close(self.gfp);
        }
    }
}

fn cstring(s: &str) -> Option<CString> {
    // A title can't hold a NUL byte; cut at the first one rather than drop the whole tag.
    let cut = s.split('\0').next().unwrap_or("");
    CString::new(cut).ok()
}

impl Mp3Encoder {
    /// Creates `path` (it must not exist yet, so a half-made file can never replace a good one), writes the ID3v2 tag
    /// and gets LAME ready.
    pub fn create(path: &Path, spec: &Mp3Spec) -> Result<Self, Mp3Error> {
        spec.validate()?;
        // SAFETY: every call below is on the handle just returned by `lame_init`, which is closed in `Drop` (also on
        // the early returns, because `enc` owns it from the moment it exists).
        let gfp = unsafe { lame::lame_init() };
        if gfp.is_null() {
            return Err(Mp3Error::Config);
        }
        let file = std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|_| Mp3Error::Io)?;
        let mut enc = Mp3Encoder {
            gfp,
            out: BufWriter::with_capacity(64 * 1024, file),
            channels: spec.channels as usize,
            audio_start: 0,
            scratch: vec![0; out_buffer_len(CHUNK_FRAMES).max(FLUSH_BYTES)],
        };
        enc.configure(spec)?;
        enc.write_id3v2()?;
        Ok(enc)
    }

    fn configure(&mut self, spec: &Mp3Spec) -> Result<(), Mp3Error> {
        let g = self.gfp;
        // SAFETY: `g` is a live handle; the setters only store numbers, and the tag setters copy the text and the picture.
        unsafe {
            lame::lame_set_in_samplerate(g, spec.sample_rate as c_int);
            lame::lame_set_num_channels(g, spec.channels as c_int);
            lame::lame_set_mode(g, if spec.channels == 1 { lame::MPEG_mode::MONO } else { lame::MPEG_mode::JOINT_STEREO });
            lame::lame_set_quality(g, ENCODER_QUALITY);
            if spec.kbps == 0 {
                lame::lame_set_VBR(g, lame::vbr_mode::vbr_mtrh);
                lame::lame_set_VBR_quality(g, VBR_QUALITY);
            } else {
                lame::lame_set_VBR(g, lame::vbr_mode::vbr_off);
                lame::lame_set_brate(g, spec.kbps as c_int);
            }
            // The Xing/Info header carries the length, so a player shows the right time without scanning the file.
            lame::lame_set_bWriteVbrTag(g, 1);
            // The tag is written by hand, first in the file, so LAME must not put it into the encoder's output.
            lame::lame_set_write_id3tag_automatic(g, 0);
            if !spec.title.is_empty() || !spec.artist.is_empty() || !spec.cover.is_empty() {
                // Only when there is something to say: an ID3 tag with no fields would be a few useless bytes.
                lame::id3tag_init(g);
                lame::id3tag_v2_only(g);
            }
            if let (Some(id), Some(text)) = (cstring("TIT2"), cstring(&spec.title)) {
                if !spec.title.is_empty() {
                    lame::id3tag_set_textinfo_utf8(g, id.as_ptr(), text.as_ptr());
                }
            }
            if let (Some(id), Some(text)) = (cstring("TPE1"), cstring(&spec.artist)) {
                if !spec.artist.is_empty() {
                    lame::id3tag_set_textinfo_utf8(g, id.as_ptr(), text.as_ptr());
                }
            }
            if !spec.cover.is_empty() && spec.cover.len() <= MAX_COVER_BYTES {
                // Returns -1 for a picture that is not JPEG, PNG or GIF: the file just has no cover.
                lame::id3tag_set_albumart(g, spec.cover.as_ptr().cast(), spec.cover.len());
            }
            if lame::lame_init_params(g) < 0 {
                return Err(Mp3Error::Config);
            }
        }
        Ok(())
    }

    fn write_id3v2(&mut self) -> Result<(), Mp3Error> {
        // SAFETY: with a null buffer and size 0, `lame_get_id3v2_tag` only reports the size it needs.
        let need = unsafe { lame::lame_get_id3v2_tag(self.gfp, std::ptr::null_mut(), 0) };
        if need == 0 {
            return Ok(());
        }
        let mut tag = vec![0 as c_uchar; need];
        // SAFETY: `tag` holds `need` bytes.
        let got = unsafe { lame::lame_get_id3v2_tag(self.gfp, tag.as_mut_ptr(), tag.len()) };
        if got == 0 || got > tag.len() {
            return Err(Mp3Error::Encode);
        }
        self.out.write_all(&tag[..got]).map_err(|_| Mp3Error::Io)?;
        self.audio_start = got as u64;
        Ok(())
    }

    /// Encodes interleaved 16-bit samples (`L R L R ...` for stereo). A trailing half frame is ignored. Writes the
    /// MP3 bytes before it returns, so nothing builds up.
    pub fn encode(&mut self, pcm: &mut [i16]) -> Result<(), Mp3Error> {
        let usable = pcm.len() - pcm.len() % self.channels;
        for chunk in pcm[..usable].chunks_mut(CHUNK_FRAMES * self.channels) {
            let frames = chunk.len() / self.channels;
            let room = self.scratch.len() as c_int;
            // SAFETY: `chunk` holds `frames` frames; `scratch` is larger than `out_buffer_len(frames)`, LAME's documented
            // worst case, so it cannot overrun. Mono reads the left buffer only.
            let n = unsafe {
                if self.channels == 2 {
                    lame::lame_encode_buffer_interleaved(self.gfp, chunk.as_mut_ptr(), frames as c_int, self.scratch.as_mut_ptr(), room)
                } else {
                    lame::lame_encode_buffer(self.gfp, chunk.as_ptr(), chunk.as_ptr(), frames as c_int, self.scratch.as_mut_ptr(), room)
                }
            };
            if n < 0 {
                return Err(Mp3Error::Encode);
            }
            self.out.write_all(&self.scratch[..n as usize]).map_err(|_| Mp3Error::Io)?;
        }
        Ok(())
    }

    /// Writes what LAME still holds, replaces the empty first frame with the real Xing/Info header and flushes the file
    /// to the operating system. The file is closed when this returns.
    pub fn finish(mut self) -> Result<(), Mp3Error> {
        let room = self.scratch.len() as c_int;
        // SAFETY: `scratch` holds at least `FLUSH_BYTES`, the size LAME documents for the last flush.
        let n = unsafe { lame::lame_encode_flush(self.gfp, self.scratch.as_mut_ptr(), room) };
        if n < 0 {
            return Err(Mp3Error::Encode);
        }
        self.out.write_all(&self.scratch[..n as usize]).map_err(|_| Mp3Error::Io)?;
        self.out.flush().map_err(|_| Mp3Error::Io)?;
        // SAFETY: as above; the function returns the frame's size, or 0 when LAME wrote no header.
        let tag_len = unsafe { lame::lame_get_lametag_frame(self.gfp, self.scratch.as_mut_ptr(), self.scratch.len()) };
        if tag_len > self.scratch.len() {
            return Err(Mp3Error::Encode);
        }
        if tag_len > 0 {
            let file = self.out.get_mut();
            file.seek(SeekFrom::Start(self.audio_start)).map_err(|_| Mp3Error::Io)?;
            file.write_all(&self.scratch[..tag_len]).map_err(|_| Mp3Error::Io)?;
            file.flush().map_err(|_| Mp3Error::Io)?;
        }
        Ok(())
    }
}
