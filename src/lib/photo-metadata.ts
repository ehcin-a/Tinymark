const GPS_IFD_POINTER_TAG = 0x8825;
const EXIF_IFD_POINTER_TAG = 0x8769;
const DATETIME_TAG = 0x0132;
const DATETIME_ORIGINAL_TAG = 0x9003;
const DATETIME_DIGITIZED_TAG = 0x9004;
const GPS_LATITUDE_REF_TAG = 0x0001;
const GPS_LATITUDE_TAG = 0x0002;
const GPS_LONGITUDE_REF_TAG = 0x0003;
const GPS_LONGITUDE_TAG = 0x0004;

type ExifPhotoInfo = {
  latitude: number | null;
  longitude: number | null;
  location: string | null;
  time: string | null;
};

type ParsedExifData = {
  latitude: number | null;
  longitude: number | null;
  rawTime: string | null;
};

type IfdValue = number | number[] | string | null;

function readFileBuffer(file: File) {
  return file.arrayBuffer();
}

function readAscii(view: DataView, offset: number, length: number) {
  let result = "";

  for (let index = 0; index < length && offset + index < view.byteLength; index += 1) {
    const byte = view.getUint8(offset + index);

    if (byte === 0) {
      break;
    }

    result += String.fromCharCode(byte);
  }

  return result;
}

function getTypeSize(type: number) {
  switch (type) {
    case 1:
    case 2:
    case 7:
      return 1;
    case 3:
      return 2;
    case 4:
    case 9:
      return 4;
    case 5:
    case 10:
      return 8;
    default:
      return 0;
  }
}

function readValue(
  view: DataView,
  entryOffset: number,
  type: number,
  count: number,
  littleEndian: boolean,
): IfdValue {
  const typeSize = getTypeSize(type);

  if (typeSize === 0 || count <= 0) {
    return null;
  }

  const valueOffset = entryOffset + 8;
  const totalSize = typeSize * count;
  const dataOffset =
    totalSize <= 4 ? valueOffset : view.getUint32(valueOffset, littleEndian);

  if (dataOffset < 0 || dataOffset + totalSize > view.byteLength) {
    return null;
  }

  if (type === 2) {
    return readAscii(view, dataOffset, count);
  }

  if (type === 3) {
    if (count === 1) {
      return view.getUint16(dataOffset, littleEndian);
    }

    return Array.from({ length: count }, (_, index) =>
      view.getUint16(dataOffset + index * 2, littleEndian),
    );
  }

  if (type === 4) {
    if (count === 1) {
      return view.getUint32(dataOffset, littleEndian);
    }

    return Array.from({ length: count }, (_, index) =>
      view.getUint32(dataOffset + index * 4, littleEndian),
    );
  }

  if (type === 5) {
    const values = Array.from({ length: count }, (_, index) => {
      const base = dataOffset + index * 8;
      const numerator = view.getUint32(base, littleEndian);
      const denominator = view.getUint32(base + 4, littleEndian);
      return denominator === 0 ? 0 : numerator / denominator;
    });

    return count === 1 ? values[0] : values;
  }

  return null;
}

function readIfd(view: DataView, offset: number, littleEndian: boolean) {
  if (offset < 0 || offset + 2 > view.byteLength) {
    return new Map<number, IfdValue>();
  }

  const entryCount = view.getUint16(offset, littleEndian);
  const entries = new Map<number, IfdValue>();

  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = offset + 2 + index * 12;

    if (entryOffset + 12 > view.byteLength) {
      break;
    }

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    entries.set(tag, readValue(view, entryOffset, type, count, littleEndian));
  }

  return entries;
}

function getStringValue(entries: Map<number, IfdValue>, tag: number) {
  const value = entries.get(tag);
  return typeof value === "string" ? value : null;
}

function extractExifTiffView(buffer: ArrayBuffer) {
  const view = new DataView(buffer);

  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
    return null;
  }

  let offset = 2;

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) {
      break;
    }

    const marker = view.getUint8(offset + 1);

    if (marker === 0xda || marker === 0xd9) {
      break;
    }

    const segmentLength = view.getUint16(offset + 2, false);

    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) {
      break;
    }

    if (marker === 0xe1 && readAscii(view, offset + 4, 6) === "Exif") {
      return new DataView(buffer, offset + 10, segmentLength - 8);
    }

    offset += segmentLength + 2;
  }

  return null;
}

function parseGpsCoordinate(values: IfdValue, reference: IfdValue) {
  if (!Array.isArray(values) || values.length < 3 || typeof reference !== "string") {
    return null;
  }

  const direction = reference.trim().toUpperCase();
  const degrees = Number(values[0]) || 0;
  const minutes = Number(values[1]) || 0;
  const seconds = Number(values[2]) || 0;
  const decimal = degrees + minutes / 60 + seconds / 3600;

  if (direction === "S" || direction === "W") {
    return -decimal;
  }

  return decimal;
}

function parseExifData(buffer: ArrayBuffer): ParsedExifData | null {
  const tiffView = extractExifTiffView(buffer);

  if (!tiffView || tiffView.byteLength < 8) {
    return null;
  }

  const endianFlag = readAscii(tiffView, 0, 2);
  const littleEndian = endianFlag === "II";

  if (endianFlag !== "II" && endianFlag !== "MM") {
    return null;
  }

  if (tiffView.getUint16(2, littleEndian) !== 42) {
    return null;
  }

  const ifd0Offset = tiffView.getUint32(4, littleEndian);
  const ifd0 = readIfd(tiffView, ifd0Offset, littleEndian);
  const exifOffset = ifd0.get(EXIF_IFD_POINTER_TAG);
  const gpsOffset = ifd0.get(GPS_IFD_POINTER_TAG);
  const exifIfd =
    typeof exifOffset === "number" ? readIfd(tiffView, exifOffset, littleEndian) : null;
  const gpsIfd =
    typeof gpsOffset === "number" ? readIfd(tiffView, gpsOffset, littleEndian) : null;
  const rawTime =
    (exifIfd ? getStringValue(exifIfd, DATETIME_ORIGINAL_TAG) : null) ??
    (exifIfd ? getStringValue(exifIfd, DATETIME_DIGITIZED_TAG) : null) ??
    getStringValue(ifd0, DATETIME_TAG);
  const latitude = gpsIfd
    ? parseGpsCoordinate(
        gpsIfd.get(GPS_LATITUDE_TAG) ?? null,
        gpsIfd.get(GPS_LATITUDE_REF_TAG) ?? null,
      )
    : null;
  const longitude = gpsIfd
    ? parseGpsCoordinate(
        gpsIfd.get(GPS_LONGITUDE_TAG) ?? null,
        gpsIfd.get(GPS_LONGITUDE_REF_TAG) ?? null,
      )
    : null;

  return {
    latitude,
    longitude,
    rawTime,
  };
}

function normalizeTime(rawTime: string | null) {
  if (!rawTime) {
    return null;
  }

  const match = rawTime.match(/(\d{2}):(\d{2})(?::\d{2})?$/);

  if (!match) {
    return null;
  }

  const hours24 = Number(match[1]);
  const minutes = match[2];
  const suffix = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  return `${hours12}:${minutes} ${suffix}`;
}

function normalizeLocationLabel(label: string | null) {
  if (!label) {
    return null;
  }

  const cleaned = label.trim().replace(/\s+/g, " ");

  if (!cleaned) {
    return null;
  }

  return cleaned.toUpperCase();
}

async function reverseGeocode(latitude: number, longitude: number) {
  const query = new URLSearchParams({
    "accept-language": "en",
    format: "jsonv2",
    lat: latitude.toFixed(6),
    lon: longitude.toFixed(6),
    zoom: "10",
  });

  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/reverse?${query.toString()}`,
      {
        headers: {
          Accept: "application/json",
        },
      },
    );

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      address?: Record<string, string>;
      display_name?: string;
      name?: string;
    };
    const address = data.address ?? {};
    const location =
      address.city ??
      address.town ??
      address.county ??
      address.state ??
      address.village ??
      address.municipality ??
      data.name ??
      data.display_name ??
      null;

    return normalizeLocationLabel(location);
  } catch {
    return null;
  }
}

export async function extractPhotoStampInfo(file: File): Promise<ExifPhotoInfo> {
  const buffer = await readFileBuffer(file);
  const parsed = parseExifData(buffer);
  const time = normalizeTime(parsed?.rawTime ?? null);
  const latitude = parsed?.latitude ?? null;
  const longitude = parsed?.longitude ?? null;
  const location =
    latitude !== null && longitude !== null
      ? await reverseGeocode(latitude, longitude)
      : null;

  return {
    latitude,
    location,
    longitude,
    time,
  };
}
