"""provide upload cloud drive"""
import asyncio
import copy
import functools
import hashlib
import importlib
import inspect
import os
import posixpath
from pathlib import Path
import re
import urllib.parse
import uuid
from asyncio import subprocess
from subprocess import Popen
from typing import Callable, Optional
from zipfile import ZipFile

import aiohttp
from loguru import logger

from utils import platform
from module.video_cover import read_cover
from module.webdav_errors import (
    WebDAVHeadProbe,
    WebDAVMoveResult,
    WebDAVUploadFailure,
    as_head_probe,
    as_move_result,
    http_failure_reason,
    is_permanent_put_status,
    retry_after_delay,
)


# pylint: disable = R0902
class CloudDriveConfig:
    """Rclone Config"""

    def __init__(
        self,
        enable_upload_file: bool = False,
        before_upload_file_zip: bool = False,
        after_upload_file_delete: bool = True,
        rclone_path: str = os.path.join(
            os.path.abspath("."), "rclone", f"rclone{platform.get_exe_ext()}"
        ),
        remote_dir: str = "",
        upload_adapter: str = "rclone",
        webdav_url: str = "",
        webdav_username: str = "",
        webdav_password: str = "",
    ):
        self.enable_upload_file = enable_upload_file
        self.before_upload_file_zip = before_upload_file_zip
        self.after_upload_file_delete = after_upload_file_delete
        self.rclone_path = rclone_path
        self.remote_dir = remote_dir
        self.upload_adapter = upload_adapter
        self.webdav_url = webdav_url
        self.webdav_username = webdav_username
        self.webdav_password = webdav_password
        self.before_upload_file_zip = before_upload_file_zip
        self.after_upload_file_delete = after_upload_file_delete
        self.rclone_path = rclone_path
        self.remote_dir = remote_dir
        self.upload_adapter = upload_adapter
        self.dir_cache: dict = {}  # for remote mkdir
        self.total_upload_success_file_count = 0
        self.aligo = None

    def pre_run(self):
        """pre run init aligo"""
        if self.enable_upload_file and self.upload_adapter == "aligo":
            CloudDrive.init_upload_adapter(self)


class CloudDrive:
    """rclone support"""

    # The WebDAV gateway in front of the storage rejects URIs longer than about
    # 330 characters with HTTP 405. Deep category folders consume most of that
    # budget, so the remote basename is shortened deterministically. Upload,
    # dashboard projection, preview and delete derive the same remote path.
    WEBDAV_MAX_URL_CHARS = 320
    WEBDAV_STALL_TIMEOUT_SECONDS = 600
    WEBDAV_STAGING_SUFFIX = ".uploading"

    @staticmethod
    def encoded_webdav_url_length(url: str, rel_path: str) -> int:
        base = (url or "").rstrip("/")
        encoded = "/".join(
            urllib.parse.quote(part, safe="") for part in rel_path.split("/")
        )
        return len(f"{base}/{encoded}")

    @staticmethod
    def fit_webdav_relative_path(url: str, rel_path: str) -> str:
        """Shorten the basename until the remote URI fits the gateway limit."""
        if not url or not rel_path:
            return rel_path
        budget = CloudDrive.WEBDAV_MAX_URL_CHARS
        staging = CloudDrive.WEBDAV_STAGING_SUFFIX
        if CloudDrive.encoded_webdav_url_length(url, rel_path + staging) <= budget:
            return rel_path
        parent, _, base_name = rel_path.rpartition("/")
        stem, extension = os.path.splitext(base_name)
        digest = hashlib.sha1(base_name.encode("utf-8")).hexdigest()[:8]
        keep = stem
        while len(keep) > 1:
            keep = keep[:-1]
            candidate = f"{keep}-{digest}{extension}"
            joined = f"{parent}/{candidate}" if parent else candidate
            if CloudDrive.encoded_webdav_url_length(url, joined + staging) <= budget:
                return joined
        fallback = f"{digest}{extension}"
        return f"{parent}/{fallback}" if parent else fallback

    @staticmethod
    def webdav_remote_relative_path(
        drive_config, save_path: str, file_name: str
    ) -> str:
        """Single source of truth for the remote object path inside the root."""
        relative = CloudDrive.get_relative_upload_path(save_path, file_name)
        remote_root = (getattr(drive_config, "remote_dir", "") or "").strip("/")
        full = f"{remote_root}/{relative}".strip("/") if remote_root else relative
        return CloudDrive.fit_webdav_relative_path(
            getattr(drive_config, "webdav_url", ""), full
        )

    @staticmethod
    def normalize_webdav_remote_path(
        drive_config: CloudDriveConfig, remote_path: str
    ) -> str:
        """Keep preview/download reads inside the configured WebDAV root."""
        if not isinstance(remote_path, str) or not remote_path.strip():
            raise ValueError("WebDAV remote path is required")

        decoded_path = urllib.parse.unquote(remote_path.strip()).replace("\\", "/")
        if "\x00" in decoded_path or "://" in decoded_path:
            raise ValueError("Invalid WebDAV remote path")
        if any(part == ".." for part in decoded_path.split("/")):
            raise ValueError("WebDAV path traversal is not allowed")

        normalized_path = posixpath.normpath(f"/{decoded_path.lstrip('/')}").lstrip("/")
        if normalized_path in ("", "."):
            raise ValueError("WebDAV remote path is required")

        remote_root = (drive_config.remote_dir or "").strip("/")
        if remote_root and not (
            normalized_path == remote_root
            or normalized_path.startswith(f"{remote_root}/")
        ):
            raise ValueError("WebDAV path is outside the configured remote root")
        return normalized_path

    @staticmethod
    def build_webdav_remote_url(
        drive_config: CloudDriveConfig, remote_path: str
    ) -> str:
        """Build an encoded WebDAV object URL from a validated remote path."""
        base_url = (drive_config.webdav_url or "").rstrip("/")
        parsed_base = urllib.parse.urlsplit(base_url)
        if parsed_base.scheme not in ("http", "https") or not parsed_base.netloc:
            raise ValueError("WebDAV URL is not configured")

        normalized_path = CloudDrive.normalize_webdav_remote_path(
            drive_config, remote_path
        )
        encoded_path = "/".join(
            urllib.parse.quote(part, safe="")
            for part in normalized_path.split("/")
        )
        return f"{base_url}/{encoded_path}"

    @staticmethod
    async def webdav_delete_path(
        drive_config: CloudDriveConfig, remote_path: str
    ) -> tuple[bool, str]:
        """Delete one object inside the configured WebDAV root before a retry."""
        remote_url = CloudDrive.build_webdav_remote_url(drive_config, remote_path)
        auth = None
        if drive_config.webdav_username:
            auth = aiohttp.BasicAuth(
                drive_config.webdav_username,
                drive_config.webdav_password,
            )

        timeout = aiohttp.ClientTimeout(total=60, connect=10)
        try:
            async with aiohttp.ClientSession(auth=auth, timeout=timeout) as session:
                async with session.delete(remote_url) as response:
                    # WebDAV 对不存在文件返回 404 时已经达到“清空异常目标”的业务结果。
                    if response.status in (200, 202, 204, 404):
                        outcome = "not_found" if response.status == 404 else "deleted"
                        logger.info(
                            f"[WebDAV] Reset target {outcome}: {remote_path}"
                        )
                        return True, outcome

                    response_text = (await response.text())[:500]
                    logger.error(
                        f"[WebDAV] Reset target failed: {response.status} - "
                        f"{response_text}"
                    )
                    return False, f"WebDAV 删除失败（HTTP {response.status}）"
        except (asyncio.TimeoutError, aiohttp.ClientError) as error:
            logger.error(
                f"[WebDAV] Reset target connection failed: "
                f"{type(error).__name__}: {error}"
            )
            return False, f"WebDAV 删除连接失败：{type(error).__name__}"

    @staticmethod
    def get_relative_upload_path(save_path: str, file_name: str) -> str:
        """Return upload path relative to save_path while preserving subfolders."""
        if not file_name:
            return ""

        def normalize_relative(path: str) -> str:
            rel_path = os.path.normpath(str(path)).replace("\\", "/")
            if rel_path == ".":
                return ""
            while rel_path.startswith("./"):
                rel_path = rel_path[2:]
            return rel_path.lstrip("/")

        normalized_file = os.path.normpath(str(file_name))
        normalized_save = os.path.normpath(str(save_path)) if save_path else ""

        if normalized_save:
            try:
                abs_save = os.path.abspath(normalized_save)
                abs_file = os.path.abspath(normalized_file)
                if os.path.commonpath([abs_save, abs_file]) == abs_save:
                    rel_path = normalize_relative(os.path.relpath(abs_file, abs_save))
                    if rel_path:
                        return rel_path
            except (OSError, ValueError):
                pass

            file_rel = normalize_relative(normalized_file)
            save_rel = normalize_relative(normalized_save).rstrip("/")
            if save_rel and file_rel.startswith(f"{save_rel}/"):
                return file_rel[len(save_rel) + 1 :]

            save_dir = os.path.basename(save_rel)
            if save_dir and file_rel.startswith(f"{save_dir}/"):
                return file_rel[len(save_dir) + 1 :]

        if not os.path.isabs(normalized_file):
            rel_path = normalize_relative(normalized_file)
            if rel_path:
                return rel_path

        return os.path.basename(normalized_file)

    @staticmethod
    def init_upload_adapter(drive_config: CloudDriveConfig):
        """Initialize the upload adapter."""
        if drive_config.upload_adapter == "aligo":
            Aligo = importlib.import_module("aligo").Aligo
            drive_config.aligo = Aligo()

    @staticmethod
    def rclone_mkdir(drive_config: CloudDriveConfig, remote_dir: str):
        """mkdir in remote"""
        with Popen(
            f'"{drive_config.rclone_path}" mkdir "{remote_dir}/"',
            shell=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        ):
            pass

    @staticmethod
    def aligo_mkdir(drive_config: CloudDriveConfig, remote_dir: str):
        """mkdir in remote by aligo"""
        if drive_config.aligo and not drive_config.aligo.get_folder_by_path(remote_dir):
            drive_config.aligo.create_folder(name=remote_dir, check_name_mode="refuse")

    @staticmethod
    def zip_file(local_file_path: str) -> str:
        """
        Zip local file
        """

        file_path_without_extension = os.path.splitext(local_file_path)[0]
        zip_file_name = file_path_without_extension + ".zip"

        with ZipFile(zip_file_name, "w") as zip_writer:
            zip_writer.write(local_file_path)

        return zip_file_name

    # pylint: disable = R0914
    @staticmethod
    async def rclone_upload_file(
        drive_config: CloudDriveConfig,
        save_path: str,
        local_file_path: str,
        progress_callback: Callable = None,
        progress_args: tuple = (),
    ) -> bool:
        """Use Rclone upload file"""
        upload_status: bool = False
        try:
            remote_dir = (
                drive_config.remote_dir
                + "/"
                + os.path.dirname(local_file_path).replace(save_path, "")
                + "/"
            ).replace("\\", "/")

            if not drive_config.dir_cache.get(remote_dir):
                CloudDrive.rclone_mkdir(drive_config, remote_dir)
                drive_config.dir_cache[remote_dir] = True

            zip_file_path: str = ""
            file_path = local_file_path
            if drive_config.before_upload_file_zip:
                zip_file_path = CloudDrive.zip_file(local_file_path)
                file_path = zip_file_path
            else:
                file_path = local_file_path

            cmd = (
                f'"{drive_config.rclone_path}" copy "{file_path}" '
                f'"{remote_dir}/" --create-empty-src-dirs --ignore-existing --progress'
            )
            proc = await asyncio.create_subprocess_shell(
                cmd, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
            )
            if proc.stdout:
                async for output in proc.stdout:
                    s = output.decode(errors="replace")
                    print(s)
                    if "Transferred" in s and "100%" in s and "1 / 1" in s:
                        logger.info(f"upload file {local_file_path} success")
                        drive_config.total_upload_success_file_count += 1
                        if drive_config.after_upload_file_delete:
                            os.remove(local_file_path)
                        if drive_config.before_upload_file_zip:
                            os.remove(zip_file_path)
                        upload_status = True
                    else:
                        pattern = (
                            r"Transferred: (.*?) / (.*?), (.*?)%, (.*?/s)?, ETA (.*?)$"
                        )
                        transferred_match = re.search(pattern, s)

                        if transferred_match:
                            if progress_callback:
                                func = functools.partial(
                                    progress_callback,
                                    transferred_match.group(1),
                                    transferred_match.group(2),
                                    transferred_match.group(3),
                                    transferred_match.group(4),
                                    transferred_match.group(5),
                                    *progress_args,
                                )

                            if inspect.iscoroutinefunction(progress_callback):
                                await func()

            await proc.wait()
        except Exception as e:
            logger.error(f"{e.__class__} {e}")
            return False

        return upload_status

    @staticmethod
    def aligo_upload_file(
        drive_config: CloudDriveConfig, save_path: str, local_file_path: str
    ):
        """aliyun upload file"""
        upload_status: bool = False
        if not drive_config.aligo:
            logger.warning("please config aligo! see README.md")
            return False

        try:
            remote_dir = (
                drive_config.remote_dir
                + "/"
                + os.path.dirname(local_file_path).replace(save_path, "")
                + "/"
            ).replace("\\", "/")

            if not drive_config.dir_cache.get(remote_dir):
                CloudDrive.aligo_mkdir(drive_config, remote_dir)
                aligo_dir = drive_config.aligo.get_folder_by_path(remote_dir)
                if aligo_dir:
                    drive_config.dir_cache[remote_dir] = aligo_dir.file_id

            zip_file_path: str = ""
            file_paths = []
            if drive_config.before_upload_file_zip:
                zip_file_path = CloudDrive.zip_file(local_file_path)
                file_paths.append(zip_file_path)
            else:
                file_paths.append(local_file_path)

            res = drive_config.aligo.upload_files(
                file_paths=file_paths,
                parent_file_id=drive_config.dir_cache[remote_dir],
                check_name_mode="refuse",
            )

            if len(res) > 0:
                drive_config.total_upload_success_file_count += len(res)
                if drive_config.after_upload_file_delete:
                    os.remove(local_file_path)

                if drive_config.before_upload_file_zip:
                    os.remove(zip_file_path)

                upload_status = True

        except Exception as e:
            logger.error(f"{e.__class__} {e}")
            return False

        return upload_status

    @staticmethod
    async def upload_file(
        drive_config: CloudDriveConfig, save_path: str, local_file_path: str
    ) -> bool:
        """Upload file
        Parameters
        ----------
        drive_config: CloudDriveConfig
            see @CloudDriveConfig

        save_path: str
            Local file save path config

        local_file_path: str
            Local file path

        Returns
        -------
        bool
            True or False
        """
        if not drive_config.enable_upload_file:
            return False

        ret: bool = False
        if drive_config.upload_adapter == "rclone":
            ret = await CloudDrive.rclone_upload_file(
                drive_config, save_path, local_file_path
            )
        elif drive_config.upload_adapter == "aligo":
            ret = CloudDrive.aligo_upload_file(drive_config, save_path, local_file_path)

        return ret

    @staticmethod
    async def upload_sidecar(drive_config: CloudDriveConfig, save_path: str, local_file_path: str) -> bool:
        """Publish a small saved cover next to its video without replacing remote files.

        Called after the parent video upload, so the destination directory exists.
        A UUID staging object plus MOVE Overwrite:F prevents partial final JPEGs.
        The local cover is retained, including when publication fails.
        """
        data = await asyncio.to_thread(read_cover, local_file_path)
        if data is None:
            return False
        if drive_config.upload_adapter != "webdav":
            if not drive_config.enable_upload_file:
                return False
            options = copy.copy(drive_config)
            options.before_upload_file_zip = False
            options.after_upload_file_delete = False
            if options.upload_adapter == "rclone":
                return await CloudDrive.rclone_upload_file(options, save_path, local_file_path)
            if options.upload_adapter == "aligo":
                return await asyncio.to_thread(CloudDrive.aligo_upload_file, options, save_path, local_file_path)
            return False

        try:
            relative = CloudDrive.get_relative_upload_path(save_path, local_file_path)
            final_path = f"{drive_config.remote_dir.strip('/')}/{relative}".strip("/")
            final_url = CloudDrive.build_webdav_remote_url(drive_config, final_path)
            staging_path = f"{final_path}.upload-{uuid.uuid4().hex}.tmp"
            staging_url = CloudDrive.build_webdav_remote_url(drive_config, staging_path)
            auth = (aiohttp.BasicAuth(drive_config.webdav_username, drive_config.webdav_password)
                    if drive_config.webdav_username else None)
            timeout = aiohttp.ClientTimeout(total=30, connect=10)
            async with aiohttp.ClientSession(auth=auth, timeout=timeout) as session:
                async with session.head(final_url, allow_redirects=True) as response:
                    if response.status in (200, 204):
                        return True  # Preserve any existing cover, even when its size differs.
                    if response.status != 404:
                        return False
                cleanup_staging = False
                try:
                    async with session.put(staging_url, data=data, headers={
                        "Content-Type": "image/jpeg", "If-None-Match": "*"
                    }) as response:
                        if response.status not in (200, 201, 204):
                            return False
                        cleanup_staging = True
                    async with session.head(staging_url) as response:
                        if response.status not in (200, 204) or int(response.headers.get("Content-Length", -1)) != len(data):
                            return False
                    async with session.request("MOVE", staging_url, headers={
                        "Destination": final_url, "Overwrite": "F"
                    }) as response:
                        status = response.status
                        if status not in (200, 201, 204, 412):
                            return False
                    async with session.head(final_url) as response:
                        return response.status in (200, 204) and (
                            status == 412 or int(response.headers.get("Content-Length", -1)) == len(data)
                        )
                finally:
                    # Do not delete a staging object when PUT refused ownership.
                    if cleanup_staging:
                        try:
                            async with session.delete(staging_url) as response:
                                await response.read()
                        except (aiohttp.ClientError, asyncio.TimeoutError):
                            logger.warning("Cover staging cleanup failed; final video and cover were not removed.")
        except (OSError, ValueError, aiohttp.ClientError, asyncio.TimeoutError) as error:
            logger.warning(f"Cover upload failed ({type(error).__name__}); local JPEG retained.")
            return False

    @staticmethod
    async def webdav_head_size(
        drive_config: CloudDriveConfig, remote_path: str, *, detail: bool = False
    ) -> Optional[int] | WebDAVHeadProbe:
        """Return a size by default; detail keeps 404 distinct from failed HEAD."""
        try:
            remote_url = CloudDrive.build_webdav_remote_url(drive_config, remote_path)
            auth = None
            if drive_config.webdav_username:
                auth = aiohttp.BasicAuth(
                    drive_config.webdav_username, drive_config.webdav_password
                )
        except (ValueError, TypeError):
            result = WebDAVHeadProbe(reason="invalid_config")
            return result if detail else None
        timeout = aiohttp.ClientTimeout(total=30, connect=15)
        try:
            async with aiohttp.ClientSession(auth=auth, timeout=timeout) as session:
                async with session.head(remote_url, allow_redirects=True) as resp:
                    size = None
                    reason = http_failure_reason(resp.status)
                    if resp.status in (200, 204):
                        try:
                            size = int(resp.headers.get("Content-Length"))
                            if size < 0:
                                size = None
                        except (ValueError, TypeError):
                            pass
                        reason = "" if size is not None else "size_unknown"
                    result = WebDAVHeadProbe(resp.status, size, reason)
        except aiohttp.InvalidURL:
            result = WebDAVHeadProbe(reason="invalid_config")
        except asyncio.TimeoutError:
            result = WebDAVHeadProbe(reason="timeout")
        except aiohttp.ClientResponseError as error:
            result = WebDAVHeadProbe(error.status or None, reason=http_failure_reason(error.status))
        except aiohttp.ClientError:
            result = WebDAVHeadProbe(reason="connection_error")
        return result if detail else result.size

    @staticmethod
    async def webdav_move_path(
        drive_config: CloudDriveConfig, source_path: str, dest_path: str,
        *, detail: bool = False,
    ) -> bool | WebDAVMoveResult:
        """Default bool stays compatible; only detailed 405/501 means unsupported."""
        try:
            source_url = CloudDrive.build_webdav_remote_url(drive_config, source_path)
            dest_url = CloudDrive.build_webdav_remote_url(drive_config, dest_path)
            auth = None
            if drive_config.webdav_username:
                auth = aiohttp.BasicAuth(
                    drive_config.webdav_username, drive_config.webdav_password
                )
        except (ValueError, TypeError):
            result = WebDAVMoveResult(reason="invalid_config")
            return result if detail else False
        headers = {
            "Destination": dest_url,
            "Overwrite": "T",
            "User-Agent": "TelegramMediaDownloader/1.0",
        }
        timeout = aiohttp.ClientTimeout(total=120, connect=15)
        try:
            async with aiohttp.ClientSession(auth=auth, timeout=timeout) as session:
                async with session.request("MOVE", source_url, headers=headers) as resp:
                    result = WebDAVMoveResult(
                        resp.status,
                        "" if resp.status in (200, 201, 204) else http_failure_reason(resp.status),
                    )
                    if not result.ok:
                        logger.error(f"[WebDAV] MOVE failed: HTTP {resp.status}")
        except aiohttp.InvalidURL:
            result = WebDAVMoveResult(reason="invalid_config")
        except asyncio.TimeoutError:
            result = WebDAVMoveResult(reason="timeout")
        except aiohttp.ClientResponseError as error:
            result = WebDAVMoveResult(error.status or None, reason=http_failure_reason(error.status))
        except aiohttp.ClientError:
            result = WebDAVMoveResult(reason="connection_error")
        return result if detail else result.ok

    @staticmethod
    async def webdav_upload_stream(
        drive_config: CloudDriveConfig,
        save_path: str,
        file_name: str,
        stream_generator,
        total_size: int,
        progress_callback: Callable = None,
        progress_args: tuple = (),
        max_retries: int = 6,
        local_path: str = None,
    ) -> bool:
        """Stream upload to WebDAV with staging PUT, size check, and stronger retries.

        When ``local_path`` names the complete local file, the body is sent with a
        fixed Content-Length straight from disk. Gateways in front of WebDAV
        storages reset long chunked uploads, so the chunked generator remains only
        as a fallback for callers that cannot provide a file.

        Strategy A (practical for Alist/Crypt WebDAV that may lack true Content-Range):
        1) If final remote already has exact size, treat as success (resume skip).
        2) PUT to a sibling ``.uploading`` staging path (avoids half-written final object).
        3) Promote with MOVE; only explicit unsupported MOVE permits a conditional
           final PUT to a confirmed-missing target, followed by size verification.
        4) Retry transient staging transfers only. Permanent failures and uncertain
           publication outcomes raise WebDAVUploadFailure without body replay.
        """
        try:
            if not drive_config.webdav_url:
                raise ValueError("missing WebDAV URL")
            auth = None
            if drive_config.webdav_username:
                auth = aiohttp.BasicAuth(
                    drive_config.webdav_username, drive_config.webdav_password
                )

            # Preserve folders created by file_path_prefix under save_path.
            rel_path = CloudDrive.get_relative_upload_path(save_path, file_name)
            base_url = drive_config.webdav_url.rstrip("/")
            # Shorten deterministically when the gateway URI budget would overflow:
            # deep category folders plus long names are rejected with HTTP 405.
            full_rel_path = CloudDrive.webdav_remote_relative_path(
                drive_config, save_path, file_name
            )
            staging_rel_path = (
                f"{full_rel_path}{CloudDrive.WEBDAV_STAGING_SUFFIX}"
            )
            remote_url = CloudDrive.build_webdav_remote_url(
                drive_config, full_rel_path
            )
            staging_url = CloudDrive.build_webdav_remote_url(
                drive_config, staging_rel_path
            )
        except (ValueError, TypeError, AttributeError, OSError):
            raise WebDAVUploadFailure("config", reason="invalid_config") from None

        logger.info(f"[WebDAV] Uploading to (Encoded): {remote_url}")
        if remote_url != f"{base_url}/{full_rel_path}":
            logger.info(f"[WebDAV] Original Path was: {full_rel_path}")

        # 终态文件已存在且大小一致时，跳过重传（断点续传的“已完成探测”）。
        if total_size > 0:
            existing_probe = as_head_probe(await CloudDrive.webdav_head_size(
                drive_config, full_rel_path, detail=True
            ))
            if existing_probe.reason == "invalid_config":
                raise WebDAVUploadFailure("config", reason="invalid_config")
            if (
                existing_probe.http_status is not None
                and is_permanent_put_status(existing_probe.http_status)
                and existing_probe.http_status not in (404, 405, 501)
            ):
                raise WebDAVUploadFailure(
                    "final_probe", existing_probe.http_status,
                    reason=existing_probe.reason,
                )
            existing_size = existing_probe.size
            if existing_size == total_size:
                logger.info(
                    f"[WebDAV] Remote already complete ({existing_size} bytes), skip: {rel_path}"
                )
                if progress_callback:
                    if inspect.iscoroutinefunction(progress_callback):
                        await progress_callback(total_size, total_size, *progress_args)
                    else:
                        progress_callback(total_size, total_size, *progress_args)
                return True

        fixed_source = None
        if local_path:
            candidate = Path(local_path)
            if candidate.is_file() and (
                total_size <= 0 or candidate.stat().st_size == total_size
            ):
                fixed_source = lambda: candidate.open("rb")
                logger.info(
                    f"[WebDAV] Fixed-length upload from local file ({total_size} bytes)"
                )

        # Wrap the generator to report progress
        async def progress_stream():
            uploaded = 0
            source_stream = (
                stream_generator() if callable(stream_generator) else stream_generator
            )
            async for chunk in source_stream:
                yield chunk
                uploaded += len(chunk)
                if progress_callback:
                    if inspect.iscoroutinefunction(progress_callback):
                        await progress_callback(uploaded, total_size, *progress_args)
                    else:
                        progress_callback(uploaded, total_size, *progress_args)

        # Uploads exceed 10 minutes for multi-GB videos, and the gateway sends no
        # bytes while the body is being consumed, so no whole-request or read
        # deadline may apply. Only connection setup is bounded; a stalled transfer
        # is detected by the uploader's own stall watchdog.
        timeout = aiohttp.ClientTimeout(
            total=None, connect=30, sock_connect=30, sock_read=None
        )

        async def reset_staging_target():
            """Remove interrupted staging object before the next attempt."""
            reset_ok, reset_message = await CloudDrive.webdav_delete_path(
                drive_config,
                staging_rel_path,
            )
            if not reset_ok:
                logger.warning(
                    f"[WebDAV] Staging target could not be reset: {reset_message}"
                )
                # 423 时多等一会，给 Crypt/Alist 释放锁
                if "423" in str(reset_message):
                    await asyncio.sleep(8)

        async def ensure_parent_dirs(session: aiohttp.ClientSession):
            parent_dir = os.path.dirname(full_rel_path).replace("\\", "/")
            if not parent_dir or parent_dir == ".":
                return
            dirs = parent_dir.split("/")
            current_path_parts = []
            for d in dirs:
                if not d:
                    continue
                current_path_parts.append(urllib.parse.quote(d))
                encoded_current_path = "/".join(current_path_parts)
                mkcol_url = f"{base_url}/{encoded_current_path}"
                if drive_config.dir_cache.get(encoded_current_path):
                    continue
                try:
                    async with session.request("MKCOL", mkcol_url) as resp:
                        if resp.status in (201, 405):
                            drive_config.dir_cache[encoded_current_path] = True
                            if resp.status == 201:
                                logger.info(f"[WebDAV] Created directory: {mkcol_url}")
                        elif resp.status == 423:
                            logger.warning(
                                f"[WebDAV] Directory locked, waiting: {mkcol_url}"
                            )
                            await asyncio.sleep(2)
                            drive_config.dir_cache[encoded_current_path] = True
                        else:
                            logger.warning(
                                f"[WebDAV] MKCOL {mkcol_url} returned {resp.status}"
                            )
                            drive_config.dir_cache[encoded_current_path] = True
                except Exception as e:
                    logger.warning(f"[WebDAV] MKCOL error: {e}")
                    drive_config.dir_cache[encoded_current_path] = True

        async def put_body(session, url: str, headers: dict):
            """PUT either fixed-length bytes from disk or a chunked generator."""
            if fixed_source is None:
                async with session.put(
                    url, data=progress_stream(), headers=headers
                ) as response:
                    return response.status, getattr(response, "headers", {})

            handle = fixed_source()
            stop = asyncio.Event()
            loop = asyncio.get_running_loop()
            owner = asyncio.current_task()
            stalled = {"value": False}

            async def report():
                last = -1
                moved_at = loop.time()
                while not stop.is_set():
                    try:
                        position = handle.tell()
                    except ValueError:
                        position = total_size
                    if position != last:
                        last = position
                        moved_at = loop.time()
                        if progress_callback:
                            if inspect.iscoroutinefunction(progress_callback):
                                await progress_callback(
                                    position, total_size, *progress_args
                                )
                            else:
                                progress_callback(position, total_size, *progress_args)
                    elif (total_size <= 0 or position < total_size) and loop.time() - moved_at > CloudDrive.WEBDAV_STALL_TIMEOUT_SECONDS:
                        # No bytes for a long time: abort instead of hanging forever.
                        stalled["value"] = True
                        if owner is not None:
                            owner.cancel()
                        return
                    await asyncio.sleep(0.5)

            monitor = asyncio.create_task(report())
            try:
                async with session.put(url, data=handle, headers=headers) as response:
                    status = response.status
                    response_headers = getattr(response, "headers", {})
            finally:
                stop.set()
                try:
                    await monitor
                except asyncio.CancelledError:
                    pass
                finally:
                    handle.close()
            if stalled["value"]:
                raise asyncio.TimeoutError("WebDAV upload stalled")
            if status in (200, 201, 204) and progress_callback:
                if inspect.iscoroutinefunction(progress_callback):
                    await progress_callback(total_size, total_size, *progress_args)
                else:
                    progress_callback(total_size, total_size, *progress_args)
            return status, response_headers

        for attempt in range(max_retries):
            backoff = min(60, 3 * (2 ** attempt))  # 3,6,12,24,48,60...
            put_headers = {
                "Content-Type": "application/octet-stream",
                "User-Agent": "TelegramMediaDownloader/1.0",
                "Expect": "",  # Disable Expect: 100-continue to avoid hangs with some WebDAV servers
            }
            if total_size > 0:
                put_headers["Content-Length"] = str(total_size)

            stage_put_complete = False
            stage = "staging_put"
            try:
                # 每次重试前清理残留 staging，避免 423 / 半文件污染最终路径。
                await reset_staging_target()

                async with aiohttp.ClientSession(auth=auth, timeout=timeout) as session:
                    await ensure_parent_dirs(session)

                    # 2. PUT stream to staging path first
                    put_status, put_response_headers = await put_body(
                        session, staging_url, put_headers
                    )
                    if True:
                        if put_status in (200, 201, 204):
                            stage_put_complete = True
                            stage = "staging_head"
                            if total_size > 0:
                                staged_probe = as_head_probe(await CloudDrive.webdav_head_size(
                                    drive_config, staging_rel_path, detail=True
                                ))
                                if staged_probe.size is not None and staged_probe.size != total_size:
                                    # A known incomplete staging body may be discarded and retried.
                                    stage_put_complete = False
                                    logger.error("[WebDAV] Staging size mismatch")
                                    await reset_staging_target()
                                    if attempt < max_retries - 1:
                                        await asyncio.sleep(backoff)
                                        continue
                                    return False
                                if not staged_probe.found or staged_probe.size is None:
                                    raise WebDAVUploadFailure(
                                        stage, staged_probe.http_status,
                                        reason=staged_probe.reason or "size_unknown",
                                    )

                            stage = "move"
                            moved = as_move_result(await CloudDrive.webdav_move_path(
                                drive_config, staging_rel_path, full_rel_path, detail=True
                            ))
                            if not moved.ok:
                                if not moved.unsupported:
                                    # Permissions, locks and unknown commit outcomes are not
                                    # evidence that MOVE is unsupported. Keep complete staging.
                                    raise WebDAVUploadFailure(
                                        stage, moved.http_status, reason=moved.reason
                                    )
                                stage = "final_probe"
                                final_probe = as_head_probe(await CloudDrive.webdav_head_size(
                                    drive_config, full_rel_path, detail=True
                                ))
                                if not final_probe.missing:
                                    raise WebDAVUploadFailure(
                                        stage, final_probe.http_status,
                                        reason="target_exists" if final_probe.found else final_probe.reason,
                                    )
                                # Capability fallback is permitted only for known absence,
                                # with a precondition protecting any concurrent final object.
                                stage = "final_put"
                                final_headers = {**put_headers, "If-None-Match": "*"}
                                final_status, _ = await put_body(
                                    session, remote_url, final_headers
                                )
                                if final_status not in (200, 201, 204):
                                    raise WebDAVUploadFailure(
                                        stage, final_status,
                                        reason=http_failure_reason(final_status),
                                    )
                                stage = "final_head"
                                published = as_head_probe(await CloudDrive.webdav_head_size(
                                    drive_config, full_rel_path, detail=True
                                ))
                                if not published.found or published.size is None:
                                    raise WebDAVUploadFailure(
                                        stage, published.http_status,
                                        reason=published.reason or "size_unknown",
                                    )
                                if total_size > 0 and published.size != total_size:
                                    raise WebDAVUploadFailure(
                                        stage, published.http_status, reason="size_mismatch"
                                    )
                                await reset_staging_target()
                            logger.info(f"WebDAV upload success: {rel_path}")
                            return True
                        if is_permanent_put_status(put_status):
                            raise WebDAVUploadFailure(
                                "staging_put", put_status,
                                reason=http_failure_reason(put_status),
                            )
                        logger.warning(
                            f"[WebDAV] Staging PUT returned HTTP {put_status} "
                            f"(attempt {attempt + 1}/{max_retries})"
                        )
                        await reset_staging_target()
                        if attempt < max_retries - 1:
                            delay = max(backoff, 8) if put_status == 423 else backoff
                            try:
                                retry_after = put_response_headers.get("Retry-After")
                            except (AttributeError, TypeError):
                                retry_after = None
                            await asyncio.sleep(retry_after_delay(retry_after, delay))
                            continue
                        return False
            except WebDAVUploadFailure:
                # Preserve HTTP/stage metadata for the downloader's no-requeue gate.
                # In particular, leave a complete staging object after MOVE failure.
                raise
            except aiohttp.InvalidURL:
                raise WebDAVUploadFailure("config", reason="invalid_config") from None
            except asyncio.TimeoutError:
                if stage_put_complete:
                    raise WebDAVUploadFailure(stage, reason="timeout") from None
                logger.error(
                    f"WebDAV upload timeout (attempt {attempt + 1}/{max_retries})"
                )
                await reset_staging_target()
                if attempt < max_retries - 1:
                    await asyncio.sleep(backoff)
                    continue
                return False
            except aiohttp.ClientError as e:
                if stage_put_complete:
                    raise WebDAVUploadFailure(stage, reason="connection_error") from None
                if isinstance(e, aiohttp.ClientResponseError) and is_permanent_put_status(e.status):
                    raise WebDAVUploadFailure(
                        "staging_put", e.status, reason=http_failure_reason(e.status)
                    ) from None
                logger.error(
                    f"WebDAV connection error (attempt {attempt + 1}/{max_retries}): {type(e).__name__}"
                )
                await reset_staging_target()
                if attempt < max_retries - 1:
                    await asyncio.sleep(backoff)
                    continue
                return False
            except Exception as e:
                # 任务被网页/Bot 取消时立即结束，不再指数退避重试。
                if "Task cancelled" in str(e):
                    logger.info(f"[WebDAV] Upload cancelled by task control: {rel_path}")
                    await reset_staging_target()
                    return False
                if stage_put_complete:
                    raise WebDAVUploadFailure(stage, reason="unknown_result") from None
                logger.error(f"WebDAV unexpected error: {type(e).__name__}")
                import traceback

                logger.debug(traceback.format_exc())
                await reset_staging_target()
                if attempt < max_retries - 1:
                    await asyncio.sleep(backoff)
                    continue
                return False

        logger.error(f"WebDAV upload failed after {max_retries} retries: {rel_path}")
        return False

    @staticmethod
    async def test_webdav_connection(
        url: str, username: str, password: str
    ) -> tuple[bool, str]:
        """Test WebDAV connectivity"""
        if not url:
            return False, "URL is empty"

        try:
            auth = None
            if username:
                auth = aiohttp.BasicAuth(username, password)

            async with aiohttp.ClientSession(auth=auth) as session:
                # 1. Try PROPFIND
                headers = {"Depth": "0", "Content-Type": "text/xml"}

                check_urls = [url]
                if not url.endswith("/"):
                    check_urls.append(url + "/")

                for check_url in check_urls:
                    try:
                        async with session.request(
                            "PROPFIND", check_url, headers=headers
                        ) as resp:
                            if resp.status in [200, 207]:
                                return True, "Connection successful"
                            elif resp.status == 401:
                                return False, "Authentication failed (401)"

                            # If 405 Method Not Allowed, try OPTIONS on this URL
                            if resp.status == 405:
                                async with session.request(
                                    "OPTIONS", check_url
                                ) as opt_resp:
                                    if opt_resp.status in [200, 204]:
                                        dav = opt_resp.headers.get("DAV", "")
                                        if dav:
                                            return (
                                                True,
                                                f"Connection successful (DAV: {dav})",
                                            )
                                        return True, "Connection successful (OPTIONS)"
                                    elif opt_resp.status == 401:
                                        return False, "Authentication failed (401)"

                    except Exception as e:
                        logger.warning(f"PROPFIND failed for {check_url}: {e}")
                        continue

                return (
                    False,
                    f"Connection failed (HTTP {resp.status if 'resp' in locals() else 'Unknown'})",
                )

        except Exception as e:
            return False, f"Connection Failed: {str(e)}"
